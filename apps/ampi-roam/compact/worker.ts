// Native policy and committed context only. No model requests, scheduled reads, transcript storage or run hooks.
import {
	awaitWithContext,
	type Context,
	checkValue,
	constant,
	deny,
	type FacetHost,
	type PiRoamPrincipal,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { conversationId, conversationKey } from "@earendil-works/pi-roam/v1/harness";
import { SessionModels } from "@earendil-works/pi-roam/v1/providers";
import { AgentConversation } from "@earendil-works/pi-roam/v1/sessions";
import {
	admitBySessionAccess,
	type Agent,
	CompactionEntry,
	type CompactionSettings,
	type ContextView,
	type ConversationView,
	DEFAULT_COMPACTION_POLICY,
	getSystemMessageText,
	type Message,
	WorkerRuntime,
} from "@earendil-works/pi-roam/v1/worker";
import { HarnessSettings, SessionHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import { CompactStatus, Snapshot } from "./contract.ts";

// P4 re-exports Durable defaults but not its compactionPolicy. Mirror its field-by-field resolution:
// conversation/model, harness/model, conversation, harness. A conversation veto beats a harness/model opt-in.
export function policy(
	run: CompactionSettings | undefined,
	agent: Pick<Agent, "model" | "compaction">,
): Snapshot {
	const { model, compaction: local } = agent;
	if (!model) return {};
	const key = `${model.provider}/${model.modelId}`;
	const exact = local?.modelOverrides?.[key];
	const layers = [exact, run?.modelOverrides?.[key], local, run];
	function field<K extends keyof typeof DEFAULT_COMPACTION_POLICY>(name: K) {
		return layers.find((layer) => layer?.[name] !== undefined)?.[name] ?? DEFAULT_COMPACTION_POLICY[name];
	}
	const result: Snapshot = {
		enabled: exact?.enabled ?? (local?.enabled === false ? false : field("enabled")),
	};
	for (const name of ["reserveTokens", "keepRecentTokens", "backgroundTokens"] as const) {
		const n = field(name);
		if (Number.isSafeInteger(n) && n >= 0) result[name] = n;
	}
	return result;
}

// pi-ai utils/estimate is not a public P4 export. These units match its per-message rounding,
// including separate system tool declarations, images, thinking, and serialized tool arguments.
function estimate(message: Message) {
	const tokens = (chars: number) => Math.ceil(chars / 3.5);
	if (message.role === "system") {
		const tools = (items?: readonly unknown[]) => (items?.length ? tokens(JSON.stringify(items).length) : 0);
		return (
			tokens(getSystemMessageText(message).length) + tools(message.toolsAdded) + tools(message.toolsRemoved)
		);
	}
	if (typeof message.content === "string") return tokens(message.content.length);
	let chars = 0;
	for (const part of message.content) {
		switch (part.type) {
			case "image":
				chars += 4800;
				break;
			case "text":
				chars += part.text.length;
				break;
			case "thinking":
				chars += part.thinking.length;
				break;
			case "toolCall":
				chars += part.name.length + JSON.stringify(part.arguments).length;
				break;
		}
	}
	return tokens(chars);
}

// Durable's estimateContext(view, []): usage predating a new summary cannot describe the new prefix.
// The next generation may additionally plan a system entry and must find a valid cut before compacting.
export function committed(view: ContextView): Snapshot {
	const { entries, head, contributions, messages } = view;
	const result: Snapshot = {};
	let through = 0,
		measured = 0,
		from = 0;
	for (let i = entries.length - 1; i >= 0; i--) {
		const entry = entries[i]!;
		through = Math.max(through, entry.id);
		if (measured || entry.id <= (head?.id ?? 0)) continue;
		for (let j = contributions[i]!.length - 1; j >= 0; j--) {
			const message = contributions[i]![j]!;
			if (message.role !== "assistant") continue;
			const u = message.usage;
			const usage = u.totalTokens || u.input + u.output + u.cacheRead + u.cacheWrite;
			if (usage > 0) {
				measured = usage;
				from = messages.lastIndexOf(message) + 1;
				break;
			}
		}
	}
	if (through) result.through = through;
	if (CompactionEntry.is(head)) {
		const reason = head.data?.reason;
		result.last = { entry: head.id };
		if (head.head !== undefined) result.last.firstKept = head.head;
		if (reason === "manual" || reason === "threshold" || reason === "overflow") result.last.reason = reason;
	}
	for (let i = from; i < messages.length; i++) measured += estimate(messages[i]!);
	if (Number.isSafeInteger(measured) && measured >= 0) result.estimated = measured;
	return result;
}

// Conversation.context scans the active range even without an `at`. Share only scalar results,
// scoped to this worker and exact conversation/tail. An overloaded worker omits the estimate;
// it does not enqueue expensive reads or return a marker for a different tail.
export function committedReads() {
	const recent = new Map<string, Snapshot>();
	const pending = new Map<string, Promise<Snapshot | undefined>>();
	return async (id: number, tail: number, load: () => Promise<ContextView>, ctx: Context) => {
		const key = `${id}:${tail}`;
		const cached = recent.get(key);
		if (cached) return cached;
		const running = pending.get(key);
		if (running) {
			const result = await awaitWithContext(running, ctx);
			if (result) return result;
			// The first reader may have disconnected. Do not return its error or borrow its grant.
			const next = pending.get(key);
			if (next) return awaitWithContext(next, ctx);
		}
		if (pending.size >= 2 || ctx.abortSignal?.aborted) return;
		const pass = load()
			.then((view) => {
				if (ctx.abortSignal?.aborted) return;
				const facts = committed(view);
				if (facts.through !== tail) return;
				if (recent.size >= 16) recent.delete(recent.keys().next().value!);
				recent.set(key, facts);
				return facts;
			})
			.catch(() => undefined)
			.finally(() => pending.delete(key));
		pending.set(key, pass);
		return pass;
	};
}

export function installCompactWorker(host: FacetHost<PiRoamPrincipal>, facts = committedReads()): void {
	const admit = admitBySessionAccess(CompactStatus);
	host.serve(
		CompactStatus,
		(target, _person, _admission, self) => {
			const harness = self.registry(SessionHarness);
			const run = self.registry(HarnessSettings);
			const models = self.get(SessionModels, { workspace: target.session, agents: "own" });
			const id = conversationId(target.conversation);
			return {
				snapshot: async (_, ctx): Promise<Snapshot> => {
					const open = harness.value;
					if (
						!open ||
						open.closing ||
						!Number.isSafeInteger(id) ||
						conversationKey(id) !== target.conversation
					)
						return {};
					const ref = await ctx.get(AgentConversation, target);
					const live = () =>
						!ctx.abortSignal?.aborted &&
						!open.closing &&
						harness.value === open &&
						ref.state.value.kind === "live" &&
						withTicks(ref, "read");
					const read = live();
					if (!read) return {};
					const view = read.view.value as ConversationView | null | undefined;
					if (view?.conversation.id !== id) return {};
					const handle = await open.durable.conversation(id, ctx);
					if (!handle || !live()) return {};
					const agent = await handle.agent(ctx);
					const result = policy(run.value.compaction, agent);
					const tail = view.entries.at(-1)?.id;
					if (tail !== undefined && live()) {
						const current = await facts(id, tail, () => handle.context(ctx, { at: tail }), ctx);
						if (current) Object.assign(result, current);
					}
					const model = agent.model;
					if (model && live() && /^[a-zA-Z0-9_.:/@-]{1,200}$/.test(model.modelId)) {
						result.model = model.modelId;
						const worker = withTicks(models, "worker");
						if (worker && models.complete.value) {
							// Picker metadata only. Never resolve credentials or request a provider definition.
							const rows = await worker.list({ query: model.modelId }, ctx).catch(() => []);
							const window = rows
								.find((row) => row.provider === model.provider)
								?.models.find((m) => m.model === model.modelId)?.contextWindow;
							if (window && Number.isSafeInteger(window) && window > 0) result.window = window;
						}
					}
					return live() && checkValue(Snapshot, result) === undefined ? result : {};
				},
			};
		},
		{
			admit: (params, principal, self) =>
				principal.kind === "person" && params.session === self.registry(WorkerRuntime).value.session
					? admit(params, principal, self)
					: constant(deny("Context: only people with Read may inspect this session")),
		},
	);
}
