// Browser-safe: no imports. Units are estimated tokens (pi-ai's chars / 3.5).

/** Window kept free above a server default's budget. */
export const DEFAULT_RESERVE = 80_000;
/** Room for the summary itself. */
const SUMMARY = 4096;

/** Durable compacts again above T - 1, so the kept messages and the summary must stay at or below it. */
export function nativeFloor(keepRecent: number) {
	return keepRecent + SUMMARY + 1;
}

/** First W with ceil(W × percent / 100) >= floor. */
export function minimumWorking(percent: number, capacity: number, reserve: number, floor: number) {
	const w = Math.floor(((floor - 1) * 100) / percent) + 1;
	return w <= capacity && Math.ceil((w * percent) / 100) <= capacity - reserve ? w : undefined;
}
