// Only an explicit owner request through the server may spend one window. A worker restart
// exposes the durable checkpoint or an uncertain claim; neither observation starts inference.
import {
	allow, BACKGROUND_CONTEXT, checkValue, constant, type Context, deny, type FacetHost, type PiRoamPrincipal, until,
	withAbortSignal, withTicks,
} from "@earendil-works/pi-roam/v1";
import { conversationId, conversationKey, type ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { SessionModels } from "@earendil-works/pi-roam/v1/providers";
import { admitBySessionAccess, WorkerRuntime } from "@earendil-works/pi-roam/v1/worker";
import { HeldThings, type Holding, type OpenHarness, SessionHarness, SessionSettings } from "@earendil-works/pi-roam/v1/worker/harness";
import { constructArc, fingerprint } from "./construct.ts";
import { BuildInput, type BuildResult, ChapterReader, type ChapterSnapshot, ChapterWriter, ChapterNeeds, NEEDS_LIMITS, type NeedsHead, type Preview, type PreviewUnavailable } from "./contract.ts";
import type { createChapterModel } from "./model.ts";
import type { ArcReceipt, BuildRecord } from "./shared.ts";
import { loadSource, projectReceipt, type Source } from "./source.ts";
import { ChapterStore, installChapterStore } from "./store.ts";
import type { ModelAnswer, ModelInput } from "./types.ts";

type Call = ReturnType<typeof createChapterModel>["call"];
// What the owner may learn about a refused preview: a category, never a message, path or transcript text.
type Unavailable = PreviewUnavailable;
const reason = (unavailable: Unavailable["unavailable"]): Unavailable => ({ unavailable });
/** Only the loader's tagged limit error explains itself. Every other failure stays unexplained (null). */
export function loaderReason(error: unknown): Unavailable | null {
	return (error as { code?: unknown } | null)?.code === "history-too-large" ? reason("history-too-large") : null;
}
function reachable(settings: SessionSettings | null | undefined, key: ConversationKey) {
	if (!settings?.known || settings.ended) return false;
	const own = settings.conversations.get(key);
	return !own?.archived && (key === settings.main || !!own?.name?.trim());
}
function choice(settings: SessionSettings | null | undefined, key: ConversationKey) {
	if (!reachable(settings, key) || !settings?.known) return;
	const own = settings.conversations.get(key);
	return own?.model ?? (key === settings.main ? settings.model : undefined);
}

export function permittedProvider(kind: string) {
	return kind === "pi.providers.deepseek" || kind === "pi.test-model-provider.faux";
}
function usable(holding: Holding | null | undefined, provider: string) {
	if (!holding || holding.agent.state.value.kind !== "live" || holding.here.state.value.kind !== "live") return false;
	for (const things of holding.things.values()) for (const item of things) {
		if (item.thing === provider && item.granted.has("use") && item.ref.state.value.kind === "live" && permittedProvider(item.kind))
			return true;
	}
	return false;
}

export function compatible(previous: ChapterSnapshot | undefined, loaded: Source) {
	const receipt = previous?.receipt;
	if (!receipt) return true;
	const { source, origins } = loaded;
	return receipt.session === source.session && receipt.selector === source.selector && receipt.tier === "b" &&
		source.items[receipt.asOfCount - 1]?.id === receipt.asOf && fingerprint(source.items.slice(0, receipt.asOfCount)) === receipt.fingerprint &&
		Object.entries(previous.origins).every(([id, origin]) => origins[id] === origin);
}

// The original engine loops over windows. Return immediately at its first validated checkpoint,
// before it can prepare another prompt or mutate the build record for a second window.
export async function oneWindow(loaded: Source, input: BuildInput, previous: ArcReceipt | undefined,
	ask: (input: ModelInput) => Promise<ModelAnswer>, signal?: AbortSignal): Promise<ChapterSnapshot> {
	const record: BuildRecord = {
		buildId: input.requestId, trigger: input.rebuild ? "rebuild" : "owner", startedAt: new Date().toISOString(),
		endedAt: "", state: "done", calls: 0, windows: 0, model: `${input.provider}/${input.model}`,
		usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 }, repairs: [], callUsage: [],
	};
	const stop = Symbol("checkpoint");
	let receipt: ArcReceipt | undefined;
	let asked = false;
	try {
		await constructArc(loaded.source, input.rebuild ? undefined : previous, record, request => {
			if (asked) throw new Error("Arc: only one authorized call");
			asked = true;
			return ask(request);
		}, undefined, undefined, previous?.nextPointId, accepted => {
			record.endedAt = new Date().toISOString();
			receipt = accepted;
			throw stop;
		}, 0, signal);
	} catch (error) { if (error !== stop) throw error; }
	if (!receipt) throw new Error("Arc: no validated window");
	const count = loaded.source.items.length;
	return {
		receipt, ...projectReceipt(loaded, receipt), revision: input.revision + 1, requestId: input.requestId,
		count, through: loaded.through, status: receipt.asOfCount < count ? "partial" : "done",
	};
}

/** A saved receipt's Needs-you head: the original replica's count and its oldest point. */
export function needsHead(conversation: ConversationKey, snapshot: ChapterSnapshot, latest: number): NeedsHead | undefined {
	const receipt = snapshot.receipt;
	if (!receipt) return;
	const points = receipt.points.filter(point => point.needsYou);
	const oldestAt = points.map(point => point.firstAt).filter(Boolean).sort()[0] ?? null;
	const { through, revision } = snapshot;
	return { conversation, needs: points.length, oldestAt, builtAt: receipt.builtAt, through, revision, stale: latest > through };
}

export function installChaptersWorker(host: FacetHost<PiRoamPrincipal>, call: Call) {
	installChapterStore(host);
	// Saved heads only: one native newest-entry read per listed conversation for `stale`, never a history scan.
	host.serve(ChapterNeeds, ({ session }, _, _admitted, self) => {
		const store = self.get(ChapterStore, {});
		const harness = self.registry(SessionHarness);
		const settings = self.registry(SessionSettings);
		async function headOf(open: OpenHarness, conversation: ConversationKey, snapshot: ChapterSnapshot, ctx: Context) {
			if (!reachable(settings.value, conversation)) return;
			const handle = await open.durable.conversation(conversationId(conversation), ctx);
			if (!handle) return;
			const tail = await handle.entries({ order: "descending" }, 1, undefined, ctx);
			return needsHead(conversation, snapshot, tail.items[0]?.id ?? 0);
		}
		async function opened(ctx: Context) {
			const open = await until(harness, value => !!value, ctx);
			if (!open || open.closing) return;
			await open.ready(ctx);
			return open;
		}
		return {
			heads: async (_, ctx) => {
				const { items, next } = await store.heads.all.page({}, NEEDS_LIMITS.conversations, ctx);
				const open = await opened(ctx);
				if (!open) return { heads: [], truncated: false };
				const heads: NeedsHead[] = [];
				for (const { conversation, snapshot } of items) {
					const head = await headOf(open, conversation, snapshot, ctx);
					if (head) heads.push(head);
				}
				return { heads, truncated: next !== undefined };
			},
			head: async ({ conversation }, ctx) => {
				const snapshot = (await store.latest.one.page({ conversation }, 1, ctx)).items[0];
				const open = snapshot && await opened(ctx);
				return (open && await headOf(open, conversation, snapshot, ctx)) ?? null;
			},
		};
	}, { admit: ({ session }, p, self) => constant(p.kind === "server" && session === self.registry(WorkerRuntime).value.session
		? allow({}) : deny("Arc: server only")) });
	const admit = admitBySessionAccess(ChapterReader);
	host.serve(ChapterReader, ({ conversation }, _, _admitted, self) => {
		const store = self.get(ChapterStore, {});
		const latest = self.liveQuery(store.latest.one, { conversation }, { first: 1 });
		return {
			snapshot: () => self.derive([latest, store.running], ([page, running]) => {
				const head = page.rows[0];
				if (!head) return null;
				return head.status === "uncertain" && running[conversation] === head.requestId ? { ...head, status: "building" as const } : head;
			}),
		};
	}, { admit: (params, p, self) => p.kind === "person" && params.session === self.registry(WorkerRuntime).value.session
		? admit(params, p, self) : constant(deny("Arc: person with Read required")) });

	host.serve(ChapterWriter, ({ session, conversation }, _, _admitted, self) => {
		const store = self.get(ChapterStore, {});
		const runtime = self.registry(WorkerRuntime);
		const harness = self.registry(SessionHarness);
		const settings = self.registry(SessionSettings);
		const held = self.registry(HeldThings);
		const models = self.get(SessionModels, { workspace: session, agents: "own" });
		const id = conversationId(conversation);
		const latest = async (ctx: Context) => (await store.latest.one.page({ conversation }, 1, ctx)).items[0];
		async function resolve(ctx: Context) {
			if (!Number.isSafeInteger(id) || conversationKey(id) !== conversation) return reason("no-access");
			const open = await until(harness, value => !!value, ctx);
			if (!open || open.closing) return reason("busy");
			await open.ready(ctx);
			const handle = await open.durable.conversation(id, ctx);
			if (!handle || !reachable(settings.value, conversation)) return reason("no-access");
			const selected = choice(settings.value, conversation);
			const worker = withTicks(models, "worker");
			if (!selected || !worker || !models.complete.value) return reason("no-model");
			const { provider, model } = selected;
			const valid = () => {
				const current = choice(settings.value, conversation);
				return !ctx.abortSignal?.aborted && runtime.value.session === session && !runtime.value.ending &&
					!open.closing && harness.value === open && current?.provider === provider && current.model === model &&
					usable(held.value, provider) && models.complete.value && models.providers.value.includes(provider);
			};
			if (!valid()) return reason("no-model");
			const [agent, rows] = await Promise.all([handle.agent(ctx), worker.list({}, ctx)]);
			const offered = rows.find(row => row.provider === provider && row.models.some(m => m.model === model));
			if (!offered || agent.model?.provider !== provider || agent.model.modelId !== model || !valid()) return reason("no-model");
			return { open, handle, provider, model, providerName: offered.name || offered.providerName, valid };
		}
		async function inspect(ctx: Context): Promise<Preview | Unavailable | null> {
			try {
				if (store.running.value[conversation] !== undefined) return reason("busy");
				const current = await resolve(ctx);
				if ("unavailable" in current) return current;
				const { provider, model, providerName, handle } = current;
				let loaded: Source;
				try { loaded = await loadSource(handle, session, conversation, ctx); }
				catch (error) { return loaderReason(error); }
				const head = await latest(ctx);
				if (!current.valid()) return reason("no-model");
				const { source, through } = loaded;
				return { provider, model, providerName, through, fingerprint: source.fingerprint,
					count: source.items.length, revision: head?.revision ?? 0 };
			} catch { return null; }
		}
		return {
			preview: async (_, ctx) => {
				return inspect(ctx);
			},
			build: async (input, ctx): Promise<BuildResult> => {
				const { requestId, revision, provider, model } = input;
				if (checkValue(BuildInput, input) !== undefined) return { status: "failed", revision: 0 };
				const command = { conversation, input };
				const stop = new AbortController();
				const active = withAbortSignal(AbortSignal.any([stop.signal, AbortSignal.timeout(320_000),
					...(ctx.abortSignal ? [ctx.abortSignal] : [])]), ctx);
				let claimed = false;
				let built: ChapterSnapshot | null = null;
				let status: BuildResult["status"] = "failed";
				try {
					const replay = await store.replay(command, active);
					if (replay) return replay;
					if (store.running.value[conversation] !== undefined) return { status: "busy", revision };
					const head = await latest(active);
					if ((head?.revision ?? 0) !== revision) return { status: "stale", revision: head?.revision ?? 0 };
					const current = await resolve(active);
					if ("unavailable" in current || current.provider !== provider || current.model !== model) return { status: "stale", revision };
					const { open, handle, valid } = current;
					const changed = () => !valid();
					const cancel = () => stop.abort();
					for (const watch of [held, settings, models.providers, models.complete, harness, runtime])
						void until<unknown>(watch, changed, active).then(cancel, cancel);
					const loaded = await loadSource(handle, session, conversation, active);
					if (!valid() || loaded.through !== input.through || loaded.source.fingerprint !== input.fingerprint ||
						(!input.rebuild && !compatible(head, loaded))) return { status: "stale", revision };
					if (!loaded.source.items.length) return { status: "empty", revision };
					// Let the local transaction settle even if the link breaks mid-commit. No model
					// request runs outside the caller's lifetime; a late claim still needs release.
					const refused = await store.claim(command, BACKGROUND_CONTEXT);
					if (refused) return refused;
					claimed = true;
					const candidate = await oneWindow(loaded, input, head?.receipt, async request => {
						const tail = await handle.entries({ order: "descending" }, 1, undefined, active);
						if (!valid() || tail.items[0]?.id !== input.through) {
							status = "stale";
							throw new Error("Arc: changed before dispatch");
						}
						status = "uncertain";
						const answer = await call(open.durable, handle, { provider, model, conversation }, request, valid, active);
						status = "failed"; // Answered; validation can still reject it.
						return answer;
					}, active.abortSignal);
					if (valid()) {
						built = candidate;
						status = candidate.status === "partial" ? "partial" : "done";
					}
				} catch { /* No provider, history or validation diagnostic crosses the worker boundary. */ }
				finally { stop.abort(); }
				if (!claimed) return { status: "failed", revision };
				return store.finish({ conversation, requestId, result: { status, revision: revision + 1 }, built }, BACKGROUND_CONTEXT);
			},
		};
	}, { admit: ({ session }, p, self) => constant(p.kind === "server" && session === self.registry(WorkerRuntime).value.session
		? allow({}) : deny("Arc: server only")) });
}
