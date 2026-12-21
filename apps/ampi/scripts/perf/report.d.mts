// Types of report.mjs (perf trace analysis). Authority: the .mjs beside this file.
import type { TraceEvent } from "./browser.mjs";

export type Limit = { id: string; label: string; unit: string; max?: number; min?: number; scenarios: string[] };
export type LimitResult = { id: string; label: string; target: string; unit: string; value: number | undefined; pass: boolean | null };
/** A V8 .cpuprofile. */
export type CpuProfile = { nodes: any[]; startTime: number; endTime?: number; samples?: number[]; timeDeltas?: number[]; [field: string]: unknown };
/**
 * summary.json. The analysis fills every section; renderSummary and checkLimits read the fields named here, and the
 * rest stays open because the runner and the drivers add their own.
 */
export type PerfSummary = {
	run: { scenario?: string; [field: string]: unknown };
	host: { cpuIdlePct?: number; memory?: string; memoryFreePct?: number; provisional: boolean };
	scenario?: { ok?: boolean; error?: string; stats?: Record<string, any> };
	milestones: Record<string, number | undefined>;
	external: Record<string, any>;
	memory: { peakRssMb?: number; idleRssMb?: number };
	switches: { first?: Record<string, number>; revisit?: Record<string, number> };
	index?: { jobs: number; complete: boolean; seconds?: number; firstRate?: number; lastRate?: number; tailRatio?: number; perSecond?: number[] };
	limits: LimitResult[];
	metrics: Record<string, number | undefined>;
	[field: string]: any;
};

/** The owner-facing targets; README.md "Targets and limits" documents them. */
export const LIMITS: Limit[];
/** A timing taken with CPU idle below this share is provisional. */
export const PROVISIONAL_IDLE_PCT: 50;
/** Reads one trace file: a JSON array, `{traceEvents}`, or the unterminated array trace.ts appends to. */
export function parseTrace(text: string): TraceEvent[];
/** `CPU.<date>.<time>.<pid>.<tid>.<seq>.cpuprofile` → { pid, tid }. */
export function profileThread(name: string): { pid: number; tid: number } | undefined;
export function quantile(values: readonly number[], q: number): number | undefined;
export function median(values: readonly number[]): number | undefined;
/** Self and total time per X span name, plus top-level spans, per thread. */
export function spanTable(events: readonly TraceEvent[]): { stats: { name: string; cat: string; count: number; total: number; self: number; max: number; rows: number; entries: TraceEvent[] }[]; topLevel: Map<string, TraceEvent[]> };
/** Busy and idle time per profile, and self time per function. */
export function profileStats(profile: CpuProfile): { busy: number; idle: number; wall: number; functions: { fn: string; where: string; self: number }[] };
/** CPU samples as nested X events on a companion track; `shiftUs` maps the profile clock onto the trace clock. */
export function profileToEvents(profile: CpuProfile, options: { pid: number; tid: number; shiftUs: number; maxDepth?: number }): TraceEvent[];
/** Profile clock → trace clock, from the clock-sync spin; undefined when no sample fell inside it. */
export function profileShift(events: readonly TraceEvent[], profile: CpuProfile, pid: number, tid: number): number | undefined;
/** The analysis behind summary.md and summary.json. Pure: unit tests feed it synthetic events. */
export function analyze(run: { events: readonly TraceEvent[]; profiles?: readonly { profile: CpuProfile; pid: number; tid: number }[]; receipt?: Record<string, unknown> }): PerfSummary;
/** Completed-jobs curve, plus the tail-rate ratio: last 10% of jobs per second ÷ first 10% per second. */
export function indexRate(ends: readonly number[], drainedUs: number | undefined): NonNullable<PerfSummary["index"]>;
/** The limits of the summary's scenario, each with its value and verdict (null: no data). */
export function checkLimits(summary: { run: PerfSummary["run"]; [field: string]: any }): LimitResult[];
/** CPU idle over the run window and the worse memory pressure reading. */
export function hostLoad(load?: { cpuIdlePct?: number; memoryBefore?: { level?: string; freePct?: number }; memoryAfter?: { level?: string; freePct?: number }; [field: string]: unknown }): PerfSummary["host"];
/** Flat numbers for `perf compare`. */
export function metrics(summary: PerfSummary): Record<string, number | undefined>;
/** One screen of Markdown: verdicts first, then where the time went. */
export function renderSummary(summary: PerfSummary): string;
/** Merges traces, writes trace.json, summary.json and summary.md, and returns the summary. */
export function report(runDir: string, options?: { extraReceipt?: Record<string, unknown> }): PerfSummary;
/** Recomputes the verdicts and writes summary.json and summary.md. */
export function writeSummary(runDir: string, summary: PerfSummary): PerfSummary;
