// Watches answers arrive and keeps when. Pi Roam shows a growing answer in the conversation's live document, step by
// step; the entry that ends it carries when the request started. Nothing here is awaited by a request.
import { BACKGROUND_CONTEXT, contribute, type FacetHost, type PiRoamPrincipal, type RegistryValue, reportError } from "@earendil-works/pi-roam/v1";
import {
	type AssistantMessage, type ConversationId, defineExtension, type EntryRecord, GenerationTask, hook, LiveDoc,
} from "@earendil-works/pi-roam/v1/worker";
import { HarnessPlugins, type OpenHarness, SessionHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import { ampiPlugin } from "../plugin.ts";
import { RESOLUTION_MS, STALL_MS, type Timing, TimingDoc } from "./contract.ts";

type Content = AssistantMessage["content"];
/** What the first content of an answer is; undefined while there are only empty beginnings. */
export function kindOf(content: Content): Timing["firstKind"] {
	for (const part of content) {
		if (part.type === "text" && part.text !== "") return "text";
		if (part.type === "thinking" && part.thinking !== "") return "thinking";
		if (part.type === "toolCall" && Object.keys(part.arguments).length > 0) return "tool";
	}
	return undefined;
}

/** What was seen of one answer. */
export class Seen {
	#first: { at: number; kind: NonNullable<Timing["firstKind"]> } | undefined;
	#last = 0;
	#content: Content | undefined;
	#stall = 0;
	#stalls = 0;
	#updates = 0;
	/** `content` as the live document has it now: the same object while it did not change. */
	see(content: Content, now: number): void {
		if (content === this.#content) return;
		this.#content = content;
		if (this.#first === undefined) {
			const kind = kindOf(content);
			if (kind === undefined) return;
			this.#first = { at: now, kind };
		} else if (now - this.#last >= STALL_MS) {
			this.#stall += now - this.#last;
			this.#stalls++;
		}
		this.#last = now;
		this.#updates++;
	}
	timing(start: number): Timing {
		const first = this.#first;
		return {
			start, updates: this.#updates, resolution: RESOLUTION_MS,
			...(first && { ttft: Math.max(0, first.at - start), firstKind: first.kind, stream: this.#last - first.at, stall: this.#stall, stalls: this.#stalls }),
		};
	}
}

/** Follows one open session: `begin` when a request starts; the rest comes from the store's own changes. */
export function follow({ durable }: OpenHarness, now = Date.now) {
	const seen = new Map<ConversationId, Seen>();
	const watched = new Map<ConversationId, () => void>();
	const failed = (error: unknown) => reportError("AmPi answer timing", error, BACKGROUND_CONTEXT);

	async function watch(id: ConversationId) {
		watched.set(id, () => {});
		const see = (live: { generation?: { message?: unknown } }) => {
			const message = live.generation?.message as AssistantMessage | undefined;
			if (message !== undefined) seen.get(id)?.see(message.content, now());
		};
		const observation = await durable.observeDoc(LiveDoc, id, {
			advance: (call) => { if (call.kind === "value") see(call.value); },
			end: () => { watched.delete(id); },
		}, BACKGROUND_CONTEXT);
		if (observation === undefined || !watched.has(id)) { observation?.detach(); watched.delete(id); return; }
		watched.set(id, () => observation.detach());
	}
	async function keep(entry: EntryRecord, message: AssistantMessage) {
		const own = seen.get(entry.conversationId);
		if (own === undefined) return;
		seen.delete(entry.conversationId);
		// Between answers there is nothing to see. The next request watches again.
		watched.get(entry.conversationId)?.();
		watched.delete(entry.conversationId);
		await durable.commit(async (tx) => { await tx.doc(TimingDoc, entry.conversationId, String(entry.id), own.timing(message.timestamp)); }, BACKGROUND_CONTEXT);
	}
	const commits = durable.observeCommits({
		advance: ({ changes }) => {
			for (const change of changes) {
				if (change.type !== "entry" || change.value.kind !== "pi.assistant") continue;
				const message = change.value.model?.[0];
				// No call into the session from here: the commit that is being told must end first.
				if (message?.role === "assistant") queueMicrotask(() => void keep(change.value, message).catch(closed));
			}
		},
		end: () => { seen.clear(); watched.clear(); },
	});
	let open = true;
	/** A session that closes takes the last records with it, and that is no fault. */
	const closed = (error: unknown) => { if (open) failed(error); };
	return {
		begin(id: ConversationId) {
			seen.set(id, new Seen());
			if (!watched.has(id)) void watch(id).catch((error) => { watched.delete(id); closed(error); });
		},
		stop() {
			open = false;
			commits.detach();
			for (const detach of watched.values()) detach();
		},
	};
}

export function timingExtension(session: RegistryValue<OpenHarness | undefined>, now = Date.now) {
	let current: { harness: OpenHarness; follow: ReturnType<typeof follow> } | undefined;
	const begin = (id: ConversationId) => {
		const harness = session.value;
		if (harness === undefined) return;
		if (current?.harness.durable !== harness.durable) {
			current?.follow.stop();
			current = { harness, follow: follow(harness, now) };
		}
		current.follow.begin(id);
	};
	return defineExtension({
		name: ampiPlugin.id("answer-timing"),
		hooks: [hook(GenerationTask, {
			beforeRequest: (_request, api) => {
				try { begin(api.conversationId); } catch (error) { reportError("AmPi answer timing", error, BACKGROUND_CONTEXT); }
				return undefined;
			},
		})],
	});
}

export function installTiming(host: FacetHost<PiRoamPrincipal>): void {
	contribute(host, ampiPlugin.id("answer-timing"), (self) => {
		self.contribute(HarnessPlugins, [timingExtension(self.registry(SessionHarness))]);
	});
}
