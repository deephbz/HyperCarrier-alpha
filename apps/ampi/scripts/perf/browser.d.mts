// Types of browser.mjs (the perf browser driver). Authority: the .mjs beside this file.

/** A Chrome trace event. */
/** Fields vary by phase (ph, name, pid, tid, ts, dur, args, ...), so every field stays open. */
export type TraceEvent = { [field: string]: any };
export const SWITCH_TARGET: "a.title";
/** Chrome to launch: an explicit binary, Playwright's newest headless shell, or the installed Google Chrome. */
export function findChrome(env?: NodeJS.ProcessEnv): string | undefined;
/** Every secret and every key-shaped link value replaced in serialized JSON. */
export function scrubText(text: string, secrets?: readonly string[]): string;
/** Chrome's events moved onto the epoch clock, in whole µs, with merged-view process names. */
export function prepareTrace(events: readonly TraceEvent[], options: { offsetUs: number; browserPid: number; meta?: Record<string, unknown> }): TraceEvent[];
/** The epoch-µs offset to add to Chrome's trace clock, from one mark seen on both clocks. */
export function clockOffset(mark: { markTraceTs: number; markPageEpochUs: number; pageSkewUs: number }): number;
/** The runner's scenario hook. */
export function runScenario(ctx: {
	url: string;
	runDir: string;
	origin?: string;
	scenario?: string;
	sessions?: number;
	epochUs?: () => number;
	signal?: AbortSignal;
	log?: (message: string) => void;
	[field: string]: unknown;
}): Promise<{ ok: boolean; marks: { name: string; ts: number; dur?: number; args?: Record<string, unknown> }[]; error?: string; stats?: Record<string, unknown> }>;
