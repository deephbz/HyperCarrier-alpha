// Durable reads this per-session setting on every generation. Never copy it into a conversation's intent.
import { isDeepStrictEqual } from "node:util";
import { DEFAULT_COMPACTION_POLICY, type CompactionSettings } from "@earendil-works/p4/v1/worker";
import { compile } from "./compile.ts";
import type { DefaultValue, Stored } from "./contract.ts";
import { DEFAULT_RESERVE as RESERVE } from "./floor.ts";
import type { Row } from "./ledger.ts";

export { RESERVE };
export type Model = { provider: string; model: string; capacity: number };
export type Overrides = Record<string, { reserveTokens: number; backgroundTokens: number }>;
export const keyOf = ({ provider, model }: Pick<Model, "provider" | "model">) => `${provider}/${model}`;

// A separate revision range prevents suspended inherited attempts from shadowing an owner choice (or vice versa).
export function defaultBudget(model: Model, settings: DefaultValue, recent = DEFAULT_COMPACTION_POLICY.keepRecentTokens) {
	if (!settings.working || model.capacity < settings.working + RESERVE) return;
	try {
		return compile({ ...model, reserve: RESERVE, enabled: true, keepRecent: recent },
			{ working: settings.working, percent: 100, keepset: true }, 2 ** 52 + settings.revision);
	} catch { return; }
}

export function overridesFor(models: Model[], settings: DefaultValue) {
	const overrides: Overrides = {};
	for (const model of models) {
		const b = defaultBudget(model, settings);
		if (b) overrides[keyOf(model)] = { reserveTokens: b.reserve, backgroundTokens: b.backgroundTokens };
	}
	return overrides;
}

export function follows(state: Stored) {
	return state.phase === "off" && (state.revision === 0 || state.follow === true);
}

// Legacy Apply pinned only backgroundTokens. A harness reserve must not shift that trigger. Likewise a
// pre-default Reset had no per-model fields at all. Newly saved exceptions pin both and need no exclusion.
export function protectChoice(overrides: Overrides, state: Stored, model: string, own?: CompactionSettings | null) {
	const exact = own?.modelOverrides?.[model];
	if (exact?.reserveTokens !== undefined && exact.backgroundTokens !== undefined) return;
	if (!follows(state) || own?.backgroundTokens !== undefined || own?.reserveTokens !== undefined ||
		exact?.backgroundTokens !== undefined || exact?.reserveTokens !== undefined) delete overrides[model];
}

// Only a real native policy match authorizes a derived budget. Keep history for precisely that policy;
// a new server revision or a model switch cannot inherit an unrelated receipt or failed-task latch.
export function inheritedRow(state: Stored, settings: DefaultValue, target: Stored["target"], background: number | undefined,
	history: Row): Row | undefined {
	if (!follows(state) || !target?.enabled || target.reserve !== RESERVE) return;
	const budget = defaultBudget(target, settings, target.keepRecent);
	if (!budget || background !== budget.backgroundTokens) return;
	if (isDeepStrictEqual(history.state.budget, budget)) return history;
	return { state: { phase: "active", revision: budget.revision, budget } };
}
