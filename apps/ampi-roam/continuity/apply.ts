// Owner-only server bridge. AgentKind replaces the whole compaction choice without a CAS.
// Re-read before writing and verify afterward; never roll back across a competing edit.
import { isDeepStrictEqual } from "node:util";
import {
	bool,
	checkValue,
	type Ctx,
	forbidden,
	type Host,
	int,
	invalid,
	obj,
	opt,
	type PiRoamPrincipal,
	type SessionId,
	type Static,
	until,
	withAbortSignal,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { callerKey, OwnerAccess, SessionAccess } from "@earendil-works/pi-roam/v1/server";
import { AgentKind, CompactionSettings, ConversationChoice } from "@earendil-works/pi-roam/v1/sessions";
import { compile } from "./compile.ts";
import type { Change, Stored as Applied } from "./contract.ts";
import type { Budget } from "./types.ts";

export type { Applied };
// read attaches the worker's fresh eligible target. save rejects if the last read/saved row changed.
export type ApplyPort = { read(): Promise<Applied>; save(state: Applied): Promise<void> };
type Policy = CompactionSettings | null;
const keyOf = (budget: Budget) => budget.provider + "/" + budget.model;
const changed = () => invalid("args", "Compaction settings changed. Refresh before configuring again.");
const denied = () => forbidden("Auto Compact requires the owner, Configure and a live conversation.");

export function patch(current: Policy, budget: Budget): CompactionSettings {
	const key = keyOf(budget);
	const overrides = current?.modelOverrides;
	return {
		...current,
		modelOverrides: { ...overrides, [key]: { ...overrides?.[key], backgroundTokens: budget.backgroundTokens, reserveTokens: budget.reserve } },
	};
}

// Retain only the field we own and enough shape to remove empty containers we introduced.
const Baseline = obj({
	absent: bool(),
	clear: bool(),
	map: bool(),
	entry: bool(),
	tokens: opt(int({ min: 0 })),
	previous: opt(int({ min: 0 })),
	reserve: opt(int({ min: 0 })),
});
type Baseline = Static<typeof Baseline>;
function remember(current: Policy, absent: boolean, key: string): Baseline {
	const map = current?.modelOverrides;
	const entry = map?.[key];
	return { absent, clear: current === null, map: !!map, entry: !!entry, tokens: entry?.backgroundTokens, reserve: entry?.reserveTokens };
}

function restore(current: Policy, key: string, base: Baseline): Policy {
	const map = { ...current?.modelOverrides };
	const entry = { ...map[key] };
	if (base.tokens === undefined) delete entry.backgroundTokens;
	else entry.backgroundTokens = base.tokens;
	if (base.reserve === undefined) delete entry.reserveTokens;
	else entry.reserveTokens = base.reserve;
	if (!base.entry && !Object.keys(entry).length) delete map[key];
	else map[key] = entry;
	const result = { ...current };
	if (!base.map && !Object.keys(map).length) delete result.modelOverrides;
	else result.modelOverrides = map;
	return base.clear && !Object.keys(result).length ? null : result;
}

const same = isDeepStrictEqual;
const inherited = "Roam cannot restore an unset choice. Reset writes the previous policy explicitly.";

/** The caller computes next from the worker's current eligible model, never from client-supplied policy. */
export async function apply(
	host: Host<PiRoamPrincipal>,
	session: SessionId,
	conversation: ConversationKey,
	expectedRevision: number,
	next: Budget | null,
	port: ApplyPort,
	ctx: Ctx<PiRoamPrincipal>,
	mode?: Change["mode"],
): Promise<Applied> {
	const principal = ctx.principal;
	if (principal?.kind !== "person") throw denied();
	const caller = callerKey(principal);
	return host.root(
		async (owner) => {
			const [access, sessionAccess] = await Promise.all([
				owner.get(OwnerAccess, { callerKey: caller }),
				owner.get(SessionAccess, { session, callerKey: caller }),
			]);
			const answer = sessionAccess.answer.value;
			if (!access.owner.value || !answer?.ticks.includes("configure")) throw denied();
			const [agent, choice] = await Promise.all([
				owner.get(AgentKind.contract, { workspace: session, thing: answer.agentThing }),
				owner.get(ConversationChoice, { session, conversation }),
			]);
			function authorized() {
				const live = sessionAccess.answer.value;
				const configure = withTicks(agent, "configure");
				if (
					!access.owner.value ||
					live?.agentThing !== answer?.agentThing ||
					!live?.ticks.includes("configure") ||
					!configure ||
					choice.archived.value ||
					(!choice.name.value && agent.main.value !== conversation) ||
					owner.abortSignal?.aborted
				)
					throw denied();
				const model = choice.model.value;
				if (next && (model?.model !== next.model || model.provider !== next.provider)) throw changed();
				return configure;
			}
			authorized();
			const read = async () => {
				const list = await until(agent.settings, () => true, owner);
				if (list.moreAfter) throw changed();
				return list.rows.find((row) => row.conversation === conversation)?.compaction;
			};
			const [prev, before] = await Promise.all([port.read(), read()]);
			const { target } = prev;
			// The session changed its model: the budget moves there, and the old model's setting goes back to what it was.
			const left = next && prev.budget && keyOf(prev.budget) !== keyOf(next) ? prev.budget : undefined;
			const budget = left ? undefined : prev.budget;
			const revision = expectedRevision + 1;
			if (prev.revision !== expectedRevision || (next && next.revision !== revision)) throw changed();
			// Native/off is an explicit exception. Pin both fields for this model: a harness model
			// override beats a conversation's general policy. Follow releases the fields we installed.
			if (mode && next) throw changed();
			if (mode === "native" && (!target || prev.phase !== "off" || prev.native)) throw changed();
			const native: Budget | undefined = mode === "native" && target && target.native ? {
				model: target.model, provider: target.provider, capacity: target.capacity, revision,
				working: 0, percent: 100, trigger: 0, ...target.native,
			} : undefined;
			if (mode === "native" && !native) throw changed();
			if (mode === "follow" && prev.phase === "off" && !prev.native) {
				authorized();
				await port.save({ revision, phase: "pending" });
				const follow: Applied = { revision, phase: "off", follow: true };
				authorized();
				await port.save(follow);
				return follow;
			}
			const pin = next ?? native ?? budget ?? prev.native;
			if (!pin || (prev.phase !== "off" && (!prev.budget || !prev.baseline))) throw changed();
			const key = keyOf(pin);
			let current = before ?? null;
			if (next || native) {
				if (
					(prev.phase !== "off" && prev.phase !== "active") ||
					!target ||
					(next && !same(compile(target, next, revision), next)) ||
					(prev.native && keyOf(prev.native) !== key)
				)
					throw changed();
				const own: unknown = JSON.parse(target.own ?? "null");
				if (own !== null && checkValue(CompactionSettings, own) !== undefined) throw changed();
				if (before !== undefined && !same(before, own)) throw changed();
				// An unset choice can still have a Durable policy inherited by a fork.
				current = own as Policy;
			}
			const saved = prev.baseline === undefined ? undefined : JSON.parse(prev.baseline);
			if (saved && checkValue(Baseline, saved) !== undefined) throw changed();
			if (left) {
				const old = current?.modelOverrides?.[keyOf(left)];
				// Changed by someone else since: theirs to keep.
				if (old?.backgroundTokens === left.backgroundTokens && old.reserveTokens === left.reserve)
					current = restore(current, keyOf(left), saved);
			}
			const base: Baseline = saved && !left ? saved : remember(current, before === undefined || saved?.absent === true, key);
			// The containers we made for the old model are still ours to remove.
			if (left) Object.assign(base, { clear: saved.clear, map: saved.map });
			// An interrupted move already wrote this: it is ours, not a setting to go back to.
			if (left && next && base.tokens === next.backgroundTokens && base.reserve === next.reserve) {
				base.entry = false;
				base.tokens = base.reserve = undefined;
			}
			const existing = current?.modelOverrides?.[key];
			const tokens = existing?.backgroundTokens;
			if (prev.native && (tokens !== prev.native.backgroundTokens || existing?.reserveTokens !== prev.native.reserve)) throw changed();
			const external =
				budget &&
				(existing?.reserveTokens !== budget.reserve || (tokens !== budget.backgroundTokens &&
				!(prev.phase === "pending" && base.previous !== undefined && tokens === base.previous)));
			const save = async (state: Applied) => {
				authorized();
				await port.save(state);
				return state;
			};
			if (external && budget) {
				await save({
					revision,
					phase: "pending",
					budget,
					baseline: prev.baseline,
					cause: "Native threshold changed. Reset to release control.",
				});
				// Do not adopt an external edit even as the starting point of a reconfiguration.
				return next
					? save({
							revision,
							phase: "conflict",
							budget,
							baseline: prev.baseline,
							cause: "Native threshold changed. Reset to release control without replacing it.",
						})
					: save({
							revision,
							phase: "off",
							cause: "Native threshold no longer matched. Left settings unchanged.",
						});
			}
			const desired = next || native ? patch(current, pin) : restore(current, key, base);
			const pending: Applied = {
				phase: "pending",
				revision,
				budget: pin,
				baseline: JSON.stringify({ ...base, previous: budget ? tokens : undefined }),
				cause: "Native change unconfirmed. Reset if interrupted.",
			};
			// A move keeps the old record until Pi Roam confirms the new setting, so an interrupted one starts again.
			if (!left) await save(pending);
			const unmoved: Applied = { ...prev, phase: "conflict", cause: "Native settings changed during the move to this model. Nothing saved." };
			const conflict = async () =>
				left ? unmoved : save({
					...pending,
					phase: "conflict",
					cause: "Native settings changed or could not be confirmed. Check them and Reset.",
				});
			if (!same(before, await read())) {
				if (left) return unmoved;
				// We never wrote the proposed threshold. Recovery must not claim ownership of it.
				if (!budget) return save({ revision, phase: "off", cause: "Native settings changed. Nothing written." });
				return save({
					...pending,
					phase: "conflict",
					budget,
					baseline: prev.baseline,
					cause: "Native settings changed before the write. Check them and Reset.",
				});
			}
			if (!same(desired, before)) {
				const configure = authorized();
				await configure.setCompaction({ conversation, compaction: desired }, owner);
				// Acknowledgement precedes publication. Wait for a different value, not necessarily ours.
				const timeout = AbortSignal.timeout(5000);
				const check = withAbortSignal(
					owner.abortSignal ? AbortSignal.any([timeout, owner.abortSignal]) : timeout,
					owner,
				);
				const after = await until(
					agent.settings,
					(list) => !same(before, list.rows.find((row) => row.conversation === conversation)?.compaction),
					check,
				);
				if (
					after.moreAfter ||
					!same(desired, after.rows.find((row) => row.conversation === conversation)?.compaction)
				)
					return conflict();
			}
			return save({
				revision,
				phase: next ? "active" : "off",
				...(next || native ? { baseline: JSON.stringify({ ...base, previous: undefined }) } : {}),
				...(next && { budget: next }),
				...(native && { native }),
				...(mode === "follow" && { follow: true }),
				...(base.absent ? { cause: inherited } : {}),
			});
		},
		ctx,
		{ principal },
	);
}
