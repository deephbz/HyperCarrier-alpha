// Durable reads this per-session setting on every generation. Never copy it into a conversation's intent.
import { DEFAULT_COMPACTION_POLICY, type CompactionSettings } from "@earendil-works/pi-roam/v1/worker";
import { compile } from "./compile.ts";
import type { DefaultValue, Stored } from "./contract.ts";
import { DEFAULT_RESERVE as RESERVE } from "./floor.ts";

export { RESERVE };
export type Model = { provider: string; model: string; capacity: number };
export type Overrides = Record<string, { reserveTokens: number; backgroundTokens: number }>;
export const keyOf = ({ provider, model }: Pick<Model, "provider" | "model">) => `${provider}/${model}`;

// A separate revision range keeps an inherited budget apart from an owner choice.
export function defaultBudget(model: Model, settings: DefaultValue, recent = DEFAULT_COMPACTION_POLICY.keepRecentTokens) {
	if (!settings.working || model.capacity < settings.working + RESERVE) return;
	try {
		return compile({ ...model, reserve: RESERVE, enabled: true, keepRecent: recent },
			{ working: settings.working, percent: 100 }, 2 ** 52 + settings.revision);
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

// A person can set one native field by hand. The default must not add the other and shift that trigger. A choice that
// pins both fields needs no exclusion.
export function protectChoice(overrides: Overrides, state: Stored, model: string, own?: CompactionSettings | null) {
	const exact = own?.modelOverrides?.[model];
	if (exact?.reserveTokens !== undefined && exact.backgroundTokens !== undefined) return;
	if (!follows(state) || own?.backgroundTokens !== undefined || own?.reserveTokens !== undefined ||
		exact?.backgroundTokens !== undefined || exact?.reserveTokens !== undefined) delete overrides[model];
}

// Only a real native policy match authorizes a derived budget.
export function inheritedState(state: Stored, settings: DefaultValue, target: Stored["target"], background: number | undefined): Stored | undefined {
	if (!follows(state) || !target?.enabled || target.reserve !== RESERVE) return;
	const budget = defaultBudget(target, settings, target.keepRecent);
	if (!budget || background !== budget.backgroundTokens) return;
	return { phase: "active", revision: budget.revision, budget };
}
