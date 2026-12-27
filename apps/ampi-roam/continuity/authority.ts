// The server writes explicit choices. This worker contributes only run defaults and checks the applied
// pi.agent document, not just the server's desired settings, before it calls a budget applied.
import { isDeepStrictEqual } from "node:util";
import {
	allow,
	awaitWithContext,
	constant,
	contribute,
	deny,
	isChordError,
	type Context,
	type FacetHost,
	type FacetSelf,
	type NativeWatchable,
	type PiRoamPrincipal,
	reportError,
	withCancel,
} from "@earendil-works/pi-roam/v1";
import { conversationId, conversationKey, type ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { ModelProvider } from "@earendil-works/pi-roam/v1/providers";
import {
	admitBySessionAccess,
	AgentDoc,
	type Agent,
	type CompactionSettings,
	WorkerRuntime,
} from "@earendil-works/pi-roam/v1/worker";
import {
	HarnessSettings,
	HeldThings,
	InterfaceHarnessParts,
	type Holding,
	type InterfaceHeld,
	interfaceSlot,
	SessionHarness,
	SessionSettings,
} from "@earendil-works/pi-roam/v1/worker/harness";
import type { Snapshot } from "../compact/contract.ts";
import { policy } from "../compact/worker.ts";
import { ampiPlugin } from "../plugin.ts";
import { compile, fits, leftModel } from "./compile.ts";
import { BudgetDefault, BudgetMove, BudgetStatus, BudgetWriter, type Status, type Stored } from "./contract.ts";
import { follows, inheritedState, keyOf as modelKey, overridesFor, protectChoice, type Model } from "./default.ts";
import { ledger, receipts as receiptLedger, transition } from "./ledger.ts";
import { type Port, turnCompaction } from "./turn.ts";

type AgentPolicy = Pick<Agent, "model" | "compaction">;
type Provider = InterfaceHeld<typeof ModelProvider>;
type Key = ConversationKey;
const keyOf = (id: number) => String(id) as Key;
const valid = (key: Key) =>
	conversationId(key) > 0 &&
	Number.isSafeInteger(conversationId(key)) &&
	conversationKey(conversationId(key)) === key;

function providers(held: Holding | null | undefined, owner: string | undefined) {
	if (!owner) return [];
	const slot = interfaceSlot(ModelProvider.name, owner);
	return (held?.things.get(slot) ?? []) as unknown as readonly Provider[];
}

// Roam can publish a reference before its first watch delivers a value. The watch
// refreshes the catalog on arrival. An unready provider proves no capacity.
function followed<T>(member: { readonly value: T }): T | undefined {
	try {
		return member.value;
	} catch (error) {
		if (isChordError(error) && error.code === "not_ready") return;
		throw error;
	}
}

// The native provider's own live picker rows. No definition, authorization or request options here.
function catalog(held: Holding | null | undefined, owner: string | undefined) {
	const models: Model[] = [];
	if (!held || followed(held.here.state)?.kind !== "live" || followed(held.agent.state)?.kind !== "live") return models;
	for (const item of providers(held, owner)) {
		if (!item.granted.has("use")) continue;
		const { ref } = item;
		if (followed(ref.state)?.kind !== "live" || !ref.granted.has("use")) continue;
		const info = followed(ref.info);
		if (info?.status !== "signedIn" || info.catalog.kind !== "listed") continue;
		const listed = followed(ref.models);
		if (!listed || listed.moreAfter) continue;
		const seen = new Set<string>(), ambiguous = new Set<string>();
		for (const {model} of listed.rows) {
			if (seen.has(model)) ambiguous.add(model);
			seen.add(model);
		}
		for (const {model, contextWindow: capacity} of listed.rows) {
			if (!ambiguous.has(model) && Number.isSafeInteger(capacity) && capacity > 0)
				models.push({ provider: item.thing, model, capacity });
		}
	}
	return models;
}

export function capacityOf(held: Holding | null | undefined, provider: string, model: string, owner: string | undefined) {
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

export function project(state: Stored, target: Stored["target"]): Status {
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
		...(target && { target }),
	};
}

const unavailable: Status = { revision: 0, phase: "off", ready: false, applied: false };
/** What the diagnostics need: the budget, and the thresholds that Pi Roam applies. */
export type Inspected = { status: Status; policy: Snapshot };
export type Inspect = (key: Key, ctx: Context) => Promise<Inspected>;
type Binding = Port & {
	inspect(key: Key, ctx: Context): Promise<Inspected>;
	status(key: Key): Status;
	read(key: Key, ctx: Context): Promise<Stored>;
	save(key: Key, expected: Stored, state: Stored, ctx: Context): Promise<boolean>;
};

export function installContinuity(host: FacetHost<PiRoamPrincipal>, _self: FacetSelf) {
	let bound: Binding | undefined;
	// A request can start the worker: it waits until the budgets are open.
	let opened = Promise.withResolvers<Binding>();
	const listeners = new Map<Key, Set<() => void>>();
	function publish() {
		for (const group of listeners.values()) for (const refresh of group) refresh();
	}
	contribute(host, ampiPlugin.id("continuity-worker"), (self) => {
		const rows = ledger(self);
		const receipts = receiptLedger(self);
		const defaults = self.get(BudgetDefault, {});
		const mover = self.get(BudgetMove, {});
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
				.get(ModelProvider.name)
				?.find(({ plugin }) => plugin === "providers" || plugin === "pi.providers")?.plugin;
		const agents = new Map<Key, AgentPolicy>();
		let current: Context | undefined;
		let detach: (() => void) | undefined;
		let following: ReturnType<typeof withCancel> | undefined;
		const versions = new Map<Key, number>();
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
		/** A worker that just started learns the model's size a moment later. Waits for it once, and not for long. */
		const waited = new Set<Key>();
		async function settled(key: Key, ctx: Context) {
			if (waited.has(key)) return;
			const known = Promise.withResolvers<void>();
			const check = () => { if (target(key)) known.resolve(); };
			const group = listeners.get(key) ?? new Set();
			listeners.set(key, group.add(check));
			const timer = setTimeout(known.resolve, 2_000);
			try {
				await load(key, ctx);
				check();
				await awaitWithContext(known.promise, ctx);
				waited.add(key);
			} finally {
				clearTimeout(timer);
				group.delete(check);
				if (!group.size) listeners.delete(key);
			}
		}
		function inherited(key: Key) {
			const agent = agents.get(key);
			if (!agent?.model || !defaults.current.value.working) return;
			const actual = policy(run.value.compaction, agent);
			return inheritedState(rows.read(key), defaults.current.value, target(key), actual.backgroundTokens);
		}
		function status(key: Key): Status {
			const local = rows.read(key);
			const resolved = inherited(key);
			const last = receipts.read(key);
			return { ...project(resolved ?? local, target(key)), revision: local.revision, serverDefault: defaults.current.value,
				inherited: follows(local), ...(last && { last }), ...(resolved && { applied: true }) };
		}
		function refresh() {
			const chosen = settings.value;
			const config = defaults.current.value;
			const overrides = overridesFor(config.working ? catalog(held.value, owner()) : [], config);
			if (chosen?.known && !chosen.ended && config.working) {
				for (const key of new Set([chosen.main, ...chosen.conversations.keys(), ...rows.keys()])) {
					const own = chosen.conversations.get(key);
					if (own?.archived) continue;
					const state = rows.read(key);
					const model = own?.model ?? (key === chosen.main ? chosen.model : undefined);
					if (model) protectChoice(overrides, state, modelKey(model), own?.compaction);
					if (state.budget) protectChoice(overrides, state, modelKey(state.budget), own?.compaction);
				}
			}
			for (const key of rows.keys()) move(key);
			const next = Object.keys(overrides).length ? { compaction: { modelOverrides: overrides } } : {};
			if (!isDeepStrictEqual(next, contribution.value)) contribution.set(next);
			publish();
		}
		/** The session's budget goes with it to another model. One that does not fit there stays saved and waits. */
		const moving = new Set<Key>();
		function move(key: Key) {
			const { phase, budget } = rows.read(key);
			const now = target(key);
			if (!current || moving.has(key) || phase !== "active" || !budget || !now || !leftModel(budget, now) || !fits(now, budget)) return;
			const ctx = current;
			moving.add(key);
			mover.move({ conversation: key }, ctx)
				.catch((error: unknown) => { if (!ctx.abortSignal?.aborted) reportError("Auto Compact: moving the budget to the new model", error, ctx); })
				.finally(() => moving.delete(key));
		}
		async function load(key: Key, ctx: Context) {
			const open = harness.value;
			if (!open || open.closing || !valid(key)) return;
			const version = versions.get(key);
			const value = await open.durable.snapshot(AgentDoc, conversationId(key), ctx);
			if (!value || ctx.abortSignal?.aborted || harness.value !== open || version !== versions.get(key))
				return;
			agents.set(key, { model: value.model, compaction: value.compaction });
			move(key);
			for (const refresh of listeners.get(key) ?? []) refresh();
		}
		function attach() {
			if (!current) return;
			detach?.();
			agents.clear();
			versions.clear();
			const open = harness.value;
			publish();
			if (!open || open.closing) return;
			const observer = open.durable.observeCommits({
				advance({ changes }) {
					for (const c of changes) {
						if (
							(c.type !== "document" && c.type !== "document.copy") ||
							c.record.kind !== "pi.agent" ||
							c.conversationId === undefined
						)
							continue;
						const key = conversationKey(c.conversationId);
						if (!defaults.current.value.working && !agents.has(key) && !listeners.has(key) && !rows.read(key).budget) continue;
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
			for (const key of new Set([...rows.keys(), ...listeners.keys()]))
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
				async inspect(key, call) {
					await load(key, call);
					if (!target(key)) await settled(key, call);
					const agent = agents.get(key);
					return { status: status(key), policy: agent ? policy(run.value.compaction, agent) : {} };
				},
				async read(key, call) {
					await load(key, call);
					const fresh = target(key);
					return { ...rows.read(key), ...(fresh && { target: fresh }) };
				},
				save: (key, expected, state, call) =>
					rows.change(key, (current) => transition(current, expected, state), call),
				async conversation(id, call) {
					const open = harness.value;
					return open && !open.closing ? open.durable.conversation(id, call) : undefined;
				},
				async report(id, receipt, call) {
					await receipts.save(keyOf(id), receipt, call);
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
					if (bound === binding) {
						bound = undefined;
						opened = Promise.withResolvers();
					}
					publish();
				},
				{ once: true },
			);
			bound = binding;
			opened.resolve(binding);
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
					: constant(deny("Only people with session Read may inspect compaction.")),
		},
	);

	host.serve(
		BudgetWriter,
		({ conversation: key }) => ({
			read: async (_, ctx) => (bound ?? (await awaitWithContext(opened.promise, ctx))).read(key, ctx),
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

	const inspect: Inspect = async (key, ctx) => (bound ?? (await awaitWithContext(opened.promise, ctx))).inspect(key, ctx);
	const extension = turnCompaction({
		conversation: async (id, ctx) => bound?.conversation(id, ctx),
		// A lost receipt never costs a summary that is already paid for.
		report: async (id, receipt, ctx) =>
			bound?.report(id, receipt, ctx).catch((error: unknown) => reportError("Auto Compact: saving the receipt", error, ctx)),
	});
	return { extension, inspect };
}
