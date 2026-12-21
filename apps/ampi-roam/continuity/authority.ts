// The server writes explicit choices. This worker contributes only run defaults and checks the applied
// pi.agent document, not just the server's desired settings, before admitting a planner.
import { isDeepStrictEqual } from "node:util";
import {
	allow,
	constant,
	contribute,
	deny,
	type Context,
	type FacetHost,
	type FacetSelf,
	type KindName,
	type NativeWatchable,
	type P4Principal,
	withCancel,
} from "@earendil-works/p4/v1";
import { conversationId, conversationKey, type ConversationKey } from "@earendil-works/p4/v1/harness";
import { ModelProviderV5 } from "@earendil-works/p4/v1/providers";
import {
	admitBySessionAccess,
	AgentDoc,
	CompactionEntry,
	CompactionTask,
	type CommitChange,
	type EntryRecord,
	type LiveState,
	type Agent,
	type CompactionSettings,
	WorkerRuntime,
} from "@earendil-works/p4/v1/worker";
import {
	HarnessSettings,
	HeldThings,
	InterfaceHarnessParts,
	type Holding,
	type InterfaceHeld,
	interfaceSlot,
	SessionHarness,
	SessionSettings,
} from "@earendil-works/p4/v1/worker/harness";
import { policy } from "../compact/worker.ts";
import { ampiPlugin } from "../plugin.ts";
import { compile } from "./compile.ts";
import { BudgetDefault, BudgetStatus, BudgetWriter, type Status, type Stored } from "./contract.ts";
import { follows, inheritedRow, keyOf as modelKey, overridesFor, protectChoice, type Model } from "./default.ts";
import { createEngine } from "./engine.ts";
import { planner } from "./fork.ts";
import { failedTask, running, withLatch } from "./latch.ts";
import {
	admit as admitBudget,
	type Latch,
	latched,
	latchNative,
	ledger,
	observe,
	transition,
	type Row,
} from "./ledger.ts";
import type { Estimate, Port, Target } from "./types.ts";

type AgentPolicy = Pick<Agent, "model" | "compaction">;
type Provider = InterfaceHeld<typeof ModelProviderV5>;
type Key = ConversationKey;
const keyOf = (id: number) => String(id) as Key;
const valid = (key: Key) =>
	conversationId(key) > 0 &&
	Number.isSafeInteger(conversationId(key)) &&
	conversationKey(conversationId(key)) === key;

// The fork's routes decide eligible models; the held thing must be that vendor's native kind.
const providerKind = (provider: string) => ("pi.providers." + provider) as KindName;
const kindOf = (target: Target) => {
	const route = planner(target);
	return route && providerKind(route.provider);
};

function providers(held: Holding | null | undefined, owner: string | undefined) {
	if (!owner) return [];
	const slot = interfaceSlot(ModelProviderV5.name, owner);
	return (held?.things.get(slot) ?? []) as unknown as readonly Provider[];
}

// The native provider's own live picker rows. No definition, authorization or request options here.
// The provider-request hook separately checks the resolved API, endpoint and capacity.
function catalog(held: Holding | null | undefined, owner: string | undefined) {
	const models: Model[] = [];
	if (!held || held.here.state.value.kind !== "live" || held.agent.state.value.kind !== "live") return models;
	for (const item of providers(held, owner)) {
		if (!item.granted.has("use")) continue;
		const { ref } = item;
		if (ref.state.value.kind !== "live" || !ref.granted.has("use") || ref.info.value.status !== "signedIn" ||
			ref.info.value.catalog.kind !== "listed" || ref.models.value.moreAfter) continue;
		const seen = new Set<string>(), ambiguous = new Set<string>();
		for (const {model} of ref.models.value.rows) {
			if (seen.has(model)) ambiguous.add(model);
			seen.add(model);
		}
		for (const {model, contextWindow: capacity} of ref.models.value.rows) {
			if (!ambiguous.has(model) && Number.isSafeInteger(capacity) && capacity > 0)
				models.push({ provider: item.thing, model, capacity });
		}
	}
	return models;
}

export function capacityOf(held: Holding | null | undefined, provider: string, model: string, owner: string | undefined) {
	const kind = kindOf({ provider, model });
	if (kind && providers(held, owner).find(p => p.thing === provider)?.kind !== kind) return;
	return catalog(held, owner).find(m => m.provider === provider && m.model === model)?.capacity;
}

export function targetOf(
	key: Key,
	settings: SessionSettings | null | undefined,
	run: CompactionSettings | undefined,
	agent: AgentPolicy | undefined,
	capacity: number | undefined,
): Stored["target"] {
	if (!settings?.known || settings.ended || !valid(key) || !agent?.model || !capacity) return;
	const own = settings.conversations.get(key);
	const chosen = own?.model ?? (key === settings.main ? settings.model : undefined);
	if (
		own?.archived ||
		(!own?.name && !own?.forkedAt && key !== settings.main) ||
		!chosen ||
		chosen.provider !== agent.model.provider ||
		chosen.model !== agent.model.modelId
	)
		return;
	const local = agent.compaction;
	if (own?.compaction !== undefined && !isDeepStrictEqual(own.compaction ?? undefined, local)) return;
	const native = policy(undefined, agent);
	const { enabled, reserveTokens: reserve, keepRecentTokens: keepRecent } = policy(run, agent);
	if (reserve === undefined || keepRecent === undefined || enabled === undefined) return;
	return {
		provider: chosen.provider,
		model: chosen.model,
		capacity,
		reserve,
		keepRecent,
		enabled,
		...(local && { own: JSON.stringify(local) }),
		...(native.reserveTokens !== undefined && native.backgroundTokens !== undefined && {
			native: { reserve: native.reserveTokens, backgroundTokens: native.backgroundTokens },
		}),
	};
}

export function project(row: Row, target: Stored["target"], estimate?: Estimate): Status {
	const { state, reading } = row;
	const latch = latched(row);
	const { revision, phase, budget, cause } = state;
	let applied = false;
	if (phase === "active" && budget && target?.enabled && target.own) {
		try {
			const exact = (JSON.parse(target.own) as CompactionSettings).modelOverrides?.[
				budget.provider + "/" + budget.model
			];
			applied =
				exact?.backgroundTokens === budget.backgroundTokens &&
				isDeepStrictEqual(compile(target, budget, revision), { ...budget });
		} catch {
			/* invalid or no longer safe */
		}
	}
	return {
		revision,
		phase,
		ready: !!target?.enabled,
		applied,
		...(budget && { budget }),
		...(cause && { cause }),
		...(reading && { reading }),
		...(target && { target }),
		...(target && estimate && target.provider === estimate.provider && target.model === estimate.model &&
			target.capacity === estimate.capacity && { overhead: estimate.overhead }),
		...(latch && { disarmed: { cause: latch.cause, task: latch.task, source: latch.source } }),
	};
}

// Durable placeSummary: owned tasks commit the entryId directly. Background writes may settle
// in a later commit, so require the successful submission and its actual entry together.
export function placement(entry: EntryRecord, changes: readonly CommitChange[], before: Row) {
	const { reading } = before;
	if (entry.kind !== CompactionEntry.kind || reading?.status !== "planned" || reading.firstKept !== entry.head) return;
	const { task, firstKept } = reading;
	const placed = changes.some(c => {
		if (c.type === "submission") {
			const write = c.value;
			return write.conversationId === entry.conversationId && write.type === "write" && write.status === "done" &&
				write.requestId === `compaction:${task}` && write.entry === entry.id;
		}
		if (c.type !== "task" || c.value.kind !== CompactionTask.definition.name || c.value.id !== task ||
			c.value.conversationId !== entry.conversationId) return false;
		const { state } = c.value;
		if (state.status !== "terminal" || state.outcome.status !== "completed") return false;
		const result = state.outcome.result;
		return !!result && typeof result === "object" && "entryId" in result && result.entryId === entry.id;
	});
	if (!placed) return;
	const { id } = entry;
	const { revision } = before.state;
	// A new receipt or owner edit can overtake the asynchronous ledger write.
	return (row: Row): Row | undefined => {
		const r = row.reading;
		if (row.state.revision !== revision || r?.status !== "planned" || r.task !== task || r.firstKept !== firstKept) return;
		return { ...row, reading: { ...r, installed: id } };
	};
}

const unavailable: Status = { revision: 0, phase: "off", ready: false, applied: false };
type Binding = Port & {
	status(key: Key): Status;
	read(key: Key, ctx: Context): Promise<Stored>;
	save(key: Key, expected: Stored, state: Stored, ctx: Context): Promise<boolean>;
	latch(key: Key): Latch | undefined;
};

export function installContinuity(host: FacetHost<P4Principal>, _self: FacetSelf) {
	let bound: Binding | undefined;
	const listeners = new Map<Key, Set<() => void>>();
	function publish() {
		for (const group of listeners.values()) for (const refresh of group) refresh();
	}
	contribute(host, ampiPlugin.id("continuity-worker"), (self) => {
		const rows = ledger(self);
		const receipts = ledger(self, true);
		const defaults = self.get(BudgetDefault, {});
		const contribution = self.writable<{ compaction?: CompactionSettings }>({});
		self.contribute(HarnessSettings, contribution);
		const harness = self.registry(SessionHarness);
		const settings = self.registry(SessionSettings);
		const run = self.registry(HarnessSettings);
		const held = self.registry(HeldThings);
		// Slots use the contributor key, not the manifest name. Never load its request code.
		const parts = self.registry(InterfaceHarnessParts);
		const owner = () =>
			parts.value
				.get(ModelProviderV5.name)
				?.find(({ plugin }) => plugin === "providers" || plugin === "pi.providers")?.plugin;
		const agents = new Map<Key, AgentPolicy>();
		const estimates = new Map<Key, Estimate>();
		let current: Context | undefined;
		let detach: (() => void) | undefined;
		let following: ReturnType<typeof withCancel> | undefined;
		const versions = new Map<Key, number>();
		// Compaction tasks pi.live lists as running, by conversation: the latch's own task keeps its fallback.
		const tasks = new Map<Key, Set<number>>();
		const none: ReadonlySet<number> = new Set();
		async function native(key: Key, task: number, trigger: string, ctx: Context) {
			if (!agents.has(key)) await load(key, ctx);
			const agent = agents.get(key);
			const resolved = inherited(key);
			if (resolved) {
				await receipts.change(key, old => {
					const now = inherited(key, old);
					return now && latchNative(now, task, trigger, now.state.revision === resolved.state.revision);
				}, ctx);
				return;
			}
			await rows.change(
				key,
				(row) => {
					const b = row.state.budget;
					// Attributable only while our override is the conversation's native policy for that model.
					const ours =
						!!b &&
						agent?.model?.provider === b.provider &&
						agent.model.modelId === b.model &&
						agent.compaction?.modelOverrides?.[b.provider + "/" + b.model]?.backgroundTokens ===
							b.backgroundTokens;
					return latchNative(row, task, trigger, ours);
				},
				ctx,
			);
		}
		function target(key: Key) {
			try {
				const open = harness.value;
				if (!open || open.closing || !current || current.abortSignal?.aborted) return;
				const agent = agents.get(key);
				if (!agent?.model) return;
				return targetOf(
					key,
					settings.value,
					run.value.compaction,
					agent,
					capacityOf(held.value, agent.model.provider, agent.model.modelId, owner()),
				);
			} catch {
				return;
			} // a held reference can go down during a hand-over
		}
		function inherited(key: Key, history: Row = receipts.read(key)) {
			const agent = agents.get(key);
			if (!agent?.model || !defaults.current.value.working) return;
			const actual = policy(run.value.compaction, agent);
			return inheritedRow(rows.read(key).state, defaults.current.value, target(key), actual.backgroundTokens, history);
		}
		function effective(key: Key) { return inherited(key) ?? rows.read(key); }
		function status(key: Key): Status {
			const local = rows.read(key);
			const resolved = inherited(key);
			const projected = project(resolved ?? local, target(key), estimates.get(key));
			return { ...projected, revision: local.state.revision, serverDefault: defaults.current.value,
				inherited: follows(local.state), ...(resolved && { applied: true }) };
		}
		function refresh() {
			const chosen = settings.value;
			const config = defaults.current.value;
			const overrides = overridesFor(config.working ? catalog(held.value, owner()) : [], config);
			if (chosen?.known && !chosen.ended && config.working) {
				for (const key of new Set([chosen.main, ...chosen.conversations.keys(), ...rows.keys()])) {
					const own = chosen.conversations.get(key);
					if (own?.archived) continue;
					const state = rows.read(key).state;
					const model = own?.model ?? (key === chosen.main ? chosen.model : undefined);
					if (model) protectChoice(overrides, state, modelKey(model), own?.compaction);
					if (state.budget) protectChoice(overrides, state, modelKey(state.budget), own?.compaction);
				}
			}
			const next = Object.keys(overrides).length ? { compaction: { modelOverrides: overrides } } : {};
			if (!isDeepStrictEqual(next, contribution.value)) contribution.set(next);
			publish();
		}
		async function load(key: Key, ctx: Context) {
			const open = harness.value;
			if (!open || open.closing || !valid(key)) return;
			const version = versions.get(key);
			const value = await open.durable.snapshot(AgentDoc, conversationId(key), ctx);
			if (!value || ctx.abortSignal?.aborted || harness.value !== open || version !== versions.get(key))
				return;
			agents.set(key, { model: value.model, compaction: value.compaction });
			for (const refresh of listeners.get(key) ?? []) refresh();
		}
		function attach() {
			if (!current) return;
			detach?.();
			agents.clear();
			estimates.clear();
			versions.clear();
			tasks.clear();
			const open = harness.value;
			publish();
			if (!open || open.closing) return;
			const observer = open.durable.observeCommits({
				advance({ changes }) {
					for (const c of changes) {
						if (c.type === "entry" && c.value.kind === CompactionEntry.kind) {
							const key = conversationKey(c.value.conversationId);
							for (const store of [rows, receipts]) {
								const confirm = placement(c.value, changes, store.read(key));
								if (confirm) queueMicrotask(() => {
									if (current && open === harness.value) void store.change(key, confirm, current).catch(() => {});
								});
							}
							continue;
						}
						if (
							c.type === "document" &&
							c.kind === "change" &&
							c.record.kind === "pi.live" &&
							c.conversationId !== undefined
						) {
							const key = conversationKey(c.conversationId);
							const live = c.value as LiveState;
							const failed = failedTask(tasks.get(key) ?? none, live);
							tasks.set(key, running(live));
							if (failed)
								queueMicrotask(() => {
									if (current && open === harness.value)
										void native(key, failed.task, failed.trigger, current).catch(() => {});
								});
							continue;
						}
						if (
							(c.type !== "document" && c.type !== "document.copy") ||
							c.record.kind !== "pi.agent" ||
							c.conversationId === undefined
						)
							continue;
						const key = conversationKey(c.conversationId);
						if (!defaults.current.value.working && !agents.has(key) && !listeners.has(key) && !rows.read(key).state.budget) continue;
						versions.set(key, (versions.get(key) ?? 0) + 1);
						agents.delete(key);
						// The commit callback may invalidate cached authority but cannot call Durable.
						queueMicrotask(() => {
							if (!current || open !== harness.value) return;
							for (const refresh of listeners.get(key) ?? []) refresh();
							void load(key, current).catch(() => {});
						});
					}
				},
				end() {
					if (open === harness.value) {
						agents.clear();
						publish();
					}
				},
			});
			detach = () => observer.detach();
			for (const key of new Set([...rows.keys(), ...listeners.keys(), ...receipts.keys()]))
				void load(key, current).catch(() => {});
			loadDefaults();
		}
		function loadDefaults() {
			const chosen = settings.value;
			if (current && defaults.current.value.working && chosen?.known && !chosen.ended) {
				for (const key of new Set([chosen.main, ...chosen.conversations.keys()])) {
					if (!agents.has(key) && !chosen.conversations.get(key)?.archived) void load(key, current).catch(() => {});
				}
			}
		}
		async function follow<T>(source: NativeWatchable<T>, ctx: Context) {
			const watch = await source.watch(ctx);
			if (ctx.abortSignal?.aborted) return;
			watch.start(async () => refresh());
			refresh();
		}
		function bindProviders() {
			if (!current) return;
			following?.cancel();
			following = withCancel(current);
			const { context } = following;
			const holding = held.value;
			if (holding) {
				for (const s of [holding.here.state, holding.agent.state]) void follow(s, context).catch(publish);
				for (const item of providers(holding, owner())) {
					if (!item.granted.has("use")) continue;
					void follow(item.ref.models, context).catch(publish);
					void follow(item.ref.info, context).catch(publish);
					void follow(item.ref.state, context).catch(publish);
				}
			}
			refresh();
		}
		self.on(harness, attach);
		self.on(held, bindProviders);
		self.on(parts, bindProviders);
		self.on(settings, () => { refresh(); loadDefaults(); });
		self.on(defaults.current, () => { refresh(); loadDefaults(); });
		self.on(run, publish);
		self.onLive(async (ctx) => {
			current = ctx;
			const stop = rows.subscribe(refresh);
			const stopReceipts = receipts.subscribe(publish);
			const binding: Binding = {
				status,
				estimate(id, estimate) {
					const key = keyOf(id);
					if (isDeepStrictEqual(estimates.get(key), estimate)) return;
					estimates.set(key, estimate);
					for (const refresh of listeners.get(key) ?? []) refresh();
				},
				async read(key, call) {
					await load(key, call);
					const fresh = target(key);
					return { ...rows.read(key).state, ...(fresh && { target: fresh }) };
				},
				latch: (key) => latched(effective(key)),
				save: (key, expected, state, call) =>
					rows.change(key, (row) => transition(row, expected, state), call),
				current(id) {
					const key = keyOf(id);
					const resolved = inherited(key);
					const row = resolved ?? rows.read(key);
					if (row.state.phase !== "active") return;
					return admitBudget(row, !!resolved || project(row, target(key)).applied, tasks.get(key) ?? none);
				},
				async report(id, reading, revision) {
					const key = keyOf(id);
					if (revision >= 2 ** 52) {
						await receipts.change(key, old => {
							const row = inherited(key, old);
							return row && observe(row, revision, reading);
						}, ctx);
					} else await rows.change(key, row => observe(row, revision, reading), ctx);
				},
				async context(id, call) {
					const open = harness.value;
					if (!open || open.closing || !binding.current(id)) return;
					const handle = await open.durable.conversation(conversationId(keyOf(id)), call);
					const view = await handle?.context(call);
					if (open === harness.value && !open.closing && binding.current(id)) return view;
				},
			};
			ctx.abortSignal?.addEventListener(
				"abort",
				() => {
					stop();
					stopReceipts();
					current = undefined;
					following?.cancel();
					detach?.();
					if (bound === binding) bound = undefined;
					publish();
				},
				{ once: true },
			);
			bound = binding;
			attach();
			bindProviders();
		});
	});

	const admit = admitBySessionAccess(BudgetStatus);
	host.serve(
		BudgetStatus,
		({ conversation: key }, _principal, _admission, self) => {
			const state = self.writable<Status>(unavailable);
			self.onLive(async (ctx) => {
				const refresh = () => {
					const next = bound?.status(key) ?? unavailable;
					if (!ctx.abortSignal?.aborted && !isDeepStrictEqual(state.value, next)) state.set(next);
				};
				const group = listeners.get(key) ?? new Set();
				listeners.set(key, group);
				group.add(refresh);
				ctx.abortSignal?.addEventListener(
					"abort",
					() => {
						group.delete(refresh);
						if (!group.size) listeners.delete(key);
					},
					{ once: true },
				);
				refresh();
				await bound?.read(key, ctx).catch(() => {});
			});
			return { snapshot: () => self.derive([state], ([value]) => value) };
		},
		{
			admit: (params, principal, self) =>
				principal.kind === "person" &&
				valid(params.conversation) &&
				params.session === self.registry(WorkerRuntime).value.session
					? admit(params, principal, self)
					: constant(deny("Only people with session Read may inspect continuity.")),
		},
	);

	host.serve(
		BudgetWriter,
		({ conversation: key }) => ({
			read: async (_, ctx) => {
				if (!bound) throw new Error("Continuity worker unavailable.");
				return bound.read(key, ctx);
			},
			save: async ({ expected, state }, ctx) => bound?.save(key, expected, state, ctx) ?? false,
		}),
		{
			admit: (params, principal, self) =>
				constant(
					principal.kind === "server" &&
						valid(params.conversation) &&
						params.session === self.registry(WorkerRuntime).value.session
						? allow({})
						: deny("Server only."),
				),
		},
	);

	const engine = createEngine({
		estimate: (id, estimate) => bound?.estimate?.(id, estimate),
		current: (id) => bound?.current(id),
		report: async (id, reading, revision) => {
			if (!bound) throw new Error("Continuity worker unavailable.");
			await bound.report(id, reading, revision);
		},
		context: async (id, ctx) => bound?.context(id, ctx),
	});
	return withLatch(engine, (id) => bound?.latch(keyOf(id)));
}
