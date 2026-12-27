// Passive metrics for an already open worker. Notifications never do I/O, retain entries,
// or hold the worker awake. The next open resumes at the server's committed bookmarks.
import { setTimeout as delay } from "node:timers/promises";
import {
	awaitWithContext,
	type Context,
	contribute,
	epochOf,
	type FacetHost,
	type FacetSelf,
	type PiRoamPrincipal,
	type Reference,
	type RegistryValue,
	reportError,
	withCancel,
} from "@earendil-works/pi-roam/v1";
import { conversationKey, inputAuthor } from "@earendil-works/pi-roam/v1/harness";
import {
	type ConversationId,
	type Cursor,
	type EntryId,
	type EntryRecord,
	type Harness,
	type Usage,
	WorkerRuntime,
} from "@earendil-works/pi-roam/v1/worker";
import {
	type KnownSettings,
	type OpenHarness,
	SessionHarness,
	SessionSettings,
} from "@earendil-works/pi-roam/v1/worker/harness";
import { ampiPlugin } from "../plugin.ts";
import { BATCH_SIZE, type MetricEvent, MetricsFeed } from "./contract.ts";

const PAGE = Math.min(32, BATCH_SIZE); // Durable also materializes images and tool output.
const MAX = 1_000_000_000; // Wire bounds; bad provider counters must not poison later entries.
function counts(usage: Usage | undefined): MetricEvent["usage"] {
	if (!usage) return;
	const { input, output, cacheRead, cacheWrite } = usage;
	if (
		![input, output, cacheRead, cacheWrite].every(
			(n) => Number.isSafeInteger(n) && n >= 0 && n <= MAX,
		)
	)
		return;
	const cost = usage.cost?.total;
	return {
		input,
		output,
		cacheRead,
		cacheWrite,
		...(Number.isFinite(cost) && cost >= 0 && cost <= MAX ? { cost } : {}),
	};
}

/** Only fields on this allowlist may leave the worker. No clock substitution for undated bookkeeping. */
export function metricEvent(entry: EntryRecord): MetricEvent | undefined {
	const message = entry.model?.[0];
	if (
		!message ||
		!Number.isSafeInteger(Math.round(message.timestamp)) ||
		message.timestamp <= 0
	)
		return;
	const base = { entry: entry.id, at: epochOf(message.timestamp) };
	if (entry.kind === "pi.assistant" && message.role === "assistant") {
		const usage = counts(message.usage);
		// Coding's assistantRows reveals nonblank text even when calls follow it.
		const text = message.content.some(
			(part) => part.type === "text" && part.text.trim() !== "",
		);
		return {
			...base,
			kind: message.stopReason === "error" ? "error" : "assistant",
			...(text && { addressable: true }),
			...(usage && { usage }),
		};
	}
	if (entry.kind === "pi.tool-result" && message.role === "toolResult") {
		const usage = counts(message.usage);
		return {
			...base,
			kind: message.isError ? "error" : "tool",
			...(usage && { usage }),
		};
	}
	// Compactions can carry a user-role message. Only actual inputs have a user row.
	if (message.role === "user") {
		const author = inputAuthor(entry);
		if (entry.kind === "pi.user" || author)
			return {
				...base,
				kind:
					entry.kind === "pi.user" || author?.kind === "person"
						? "input"
						: "other",
				addressable: true,
			};
	}
	return { ...base, kind: "other" };
}

type Feed = Reference<typeof MetricsFeed>;

/** One conversation page. Never wait for the server inside a Durable transaction. */
async function page(
	feed: Feed,
	durable: Harness,
	settings: KnownSettings,
	id: ConversationId,
	ctx: Context,
) {
	const conversation = conversationKey(id);
	const choice = settings.conversations.get(conversation);
	const record = await durable.commit((tx) => tx.conversation(id), ctx);
	// Same visibility as pi.search: exclude internal task conversations, not registered agents.
	if (
		!record ||
		(record.owner !== undefined &&
			conversation !== settings.main &&
			choice?.name === undefined &&
			!choice?.archived)
	)
		return false;
	const bookmark = await feed.bookmark({ conversation }, ctx);
	if (!bookmark) return false;
	const inherited = record.parent?.at ?? 0;
	const upper = (await durable.commit((tx) => tx.latestEntryId(id), ctx)) ?? 0;
	if (bookmark.through > upper) {
		await feed.trim(
			{ conversation, bookmark, through: upper > inherited ? upper : 0 },
			ctx,
		);
		return false;
	}
	const after = Math.max(inherited, bookmark.through);
	if (after >= upper) return false;
	const batch = await durable.commit(
		(tx) =>
			tx.scanEntries(
				{
					conversationId: id,
					order: "ascending",
					minEntryId: (after + 1) as EntryId,
					maxEntryId: upper as EntryId,
				},
				PAGE,
			),
		ctx,
	);
	const through = batch.items.at(-1)?.id;
	if (through === undefined) return false;
	const events: MetricEvent[] = [];
	for (const entry of batch.items) {
		if (entry.conversationId !== id) continue;
		const event = metricEvent(entry);
		if (event) events.push(event);
	}
	const ack = await feed.index(
		{
			conversation,
			generation: bookmark.generation,
			after: bookmark.through,
			through,
			events,
		},
		ctx,
	);
	if (!ack || ack.through < through)
		throw new Error("metrics bookmark changed");
	return ack.through < upper;
}

export function installMetricsWorker(
	host: FacetHost<PiRoamPrincipal>,
	_self: FacetSelf,
) {
	contribute(host, ampiPlugin.id("metrics-observer"), (self) => {
		const runtime = self.registry(WorkerRuntime);
		const harness = self.registry(SessionHarness);
		const settings = self.registry(SessionSettings);
		self.onLive(async (ctx) => {
			const feed = runtime.value.host.hold(MetricsFeed, {}, ctx);
			try {
				await follow(feed, harness, settings, ctx);
			} finally {
				feed.release();
			}
		});
	});
}

async function follow(
	feed: Feed,
	harness: RegistryValue<OpenHarness | undefined>,
	settings: RegistryValue<SessionSettings | null | undefined>,
	ctx: Context,
) {
	const stops: (() => Promise<unknown>)[] = [];
	let observation: { detach(): void } | undefined;
	let wake = Promise.withResolvers<void>();
	let pass: ReturnType<typeof withCancel> | undefined;
	const pending = new Set<ConversationId>();
	let discover = true;
	let retry = true;
	let cursor: Cursor | undefined;
	function scan() {
		discover = true;
		cursor = undefined;
		wake.resolve();
	}
	function refresh() {
		retry = true;
		scan();
	}
	function attach() {
		pass?.cancel();
		observation?.detach();
		pending.clear();
		observation = harness.value?.durable.observeCommits({
			advance: ({ changes }) => {
				for (const change of changes)
					if (change.type === "entry") {
						retry = true;
						// If the feed is offline for a long time, replace excess notifications with one rediscovery.
						if (pending.size >= BATCH_SIZE) {
							scan();
							break;
						}
						pending.add(change.value.conversationId);
						wake.resolve();
					}
			},
			end: () => pass?.cancel(),
		});
		refresh();
	}
	try {
		const opened = await harness.watch(ctx);
		stops.push(() => opened.stop());
		opened.start(async () => attach());
		attach();
		const choices = await settings.watch(ctx);
		stops.push(() => choices.stop());
		let previous = choices.value?.known ? choices.value : undefined;
		choices.start(async (call) => {
			if (call.kind !== "value") return;
			const next = call.value?.known ? call.value : undefined;
			if (
				previous?.main !== next?.main ||
				previous?.ended !== next?.ended ||
				previous?.conversations !== next?.conversations
			)
				refresh();
			previous = next;
		});
		const connected = await feed.state.watch(ctx);
		stops.push(() => connected.stop());
		connected.start(async (call) => {
			if (call.kind !== "value") return;
			pass?.cancel();
			if (call.value.kind === "live") refresh();
		});
		for (;;) {
			await awaitWithContext(wake.promise, ctx);
			wake = Promise.withResolvers();
			const open = harness.value;
			const config = settings.value;
			if (
				!open ||
				open.closing ||
				!config?.known ||
				config.ended ||
				feed.state.value.kind !== "live"
			)
				continue;
			pass = withCancel(ctx);
			const active = pass.context;
			try {
				// Alternate discovery with committed work, and rotate long transcripts behind fresh activity.
				if (discover && pending.size < PAGE) {
					const from = cursor;
					discover = false;
					const rows = await open.durable.commit(
						(tx) => tx.scanConversations({ order: "descending" }, PAGE, from),
						active,
					);
					active.abortSignal?.throwIfAborted();
					for (const record of rows.items) pending.add(record.id);
					if (!discover) {
						cursor = rows.next;
						discover = cursor !== undefined;
					}
				}
				const id = pending.values().next().value;
				if (id !== undefined) {
					pending.delete(id);
					if (
						(await page(feed, open.durable, config, id, active)) &&
						!active.abortSignal?.aborted
					)
						pending.add(id);
				}
				if (discover || pending.size) {
					await delay(10, undefined, { signal: active.abortSignal });
					wake.resolve();
				}
			} catch {
				if (!active.abortSignal?.aborted) {
					// At most one delayed retry per external wake. No background loop on a broken feed.
					if (retry) {
						reportError(
							"AmPi metrics",
							new Error("Background scan failed"),
							ctx,
						);
						retry = false;
						await delay(1000, undefined, { signal: ctx.abortSignal });
						scan();
					}
				}
			} finally {
				pass.cancel();
				pass = undefined;
			}
		}
	} catch {
		if (!ctx.abortSignal?.aborted)
			reportError("AmPi metrics", new Error("Observer stopped"), ctx);
	} finally {
		observation?.detach();
		await Promise.all(stops.map((stop) => stop()));
	}
}
