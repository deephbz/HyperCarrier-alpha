// Admission uses the native minimum. The control forecasts the same planned-summary minimum the engine checks.
// Browser-safe: no imports. Units are estimated tokens (pi-ai's chars / 3.5) except `cap`, a provider output cap.

/** Reading.cause of a planner skipped because the planned summary could not fit under the trigger. Status is
 * "declined" and native compaction runs for that task; it is not a failure and does not latch. */
export const TOO_SMALL = "Working budget too small for a planned summary";

/** Allow a managed trigger even if only native compaction fits. */
export const NATIVE_SUMMARY_CAP = 4096;

/** Headings, the dropped-result index (at most 10 lines of 200 characters) and its notes. */
export const SECTION_ALLOWANCE = 1000;

/** Keepset's cap on verbatim tool outputs in a summary. keep.ts enforces it. */
export function keepCap(working: number): number {
	return Math.min(20_000, Math.floor(working / 4));
}

/** Keepset's cap on the conversation record in a summary. keep.ts enforces it. */
export function recordCap(working: number): number {
	return Math.min(12_000, keepCap(working));
}

/** Inclusive: Durable compacts again above T - 1, so the installed context must stay at most T - 1. */
export function minTrigger(input: { recent: number; cap: number; promptEstimate: number }): number {
	const { recent, cap, promptEstimate } = input;
	if (![recent, cap, promptEstimate].every((n) => Number.isSafeInteger(n) && n >= 0))
		throw new Error("Invalid trigger floor input.");
	return recent + cap + promptEstimate + 1;
}

export function nativeFloor(keepRecent: number) {
	return minTrigger({ recent: keepRecent, cap: NATIVE_SUMMARY_CAP, promptEstimate: 0 });
}

/** Forecast only, never admission or dispatch. Replace with the last matching request when available. */
export const COLD_OVERHEAD = 32_000;
export const DEFAULT_RESERVE = 80_000;

/** At dispatch use the actual retained tail and the larger of the active system and provider framing.
 * The editor uses the configured recent allowance and the last observed system/tools estimate. */
export function triggerFloor(input: {
	keepRecent: number;
	working: number;
	keepset: boolean;
	plannerCap: number;
	overhead: number;
}): number {
	const { keepRecent: recent, working, keepset, plannerCap: cap, overhead } = input;
	const sections = recordCap(working) + SECTION_ALLOWANCE + (keepset ? keepCap(working) : 0);
	return minTrigger({ recent, cap, promptEstimate: overhead + sections });
}

/** First W with ceil(W × percent / 100) >= floor(W). Floors never decrease, so skip directly to
 * the first W that could fit each new bound. A binary search can miss jumps at quarter boundaries. */
export function minimumWorking(percent: number, capacity: number, reserve: number, floor: (w: number) => number, start = 1) {
	if (!Number.isInteger(percent) || percent < 1 || percent > 100) return;
	let w = start;
	while (w <= capacity) {
		const trigger = Math.ceil(w * percent / 100);
		if (trigger > capacity - reserve) return;
		const required = floor(w);
		if (trigger >= required) return w;
		w = Math.floor((required - 1) * 100 / percent) + 1;
	}
}
