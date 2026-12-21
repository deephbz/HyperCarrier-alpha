// Types of compare.mjs (perf group summaries and A/B verdicts). Authority: the .mjs beside this file.
import type { PerfSummary } from "./report.mjs";

export type MetricStats = { median: number | undefined; mad: number | undefined; min: number; max: number; n: number };
export type LimitTally = { id: string; label: string; target: string; unit: string; pass: number; fail: number; noData: number; median: number | undefined; max: number | undefined };
export type GroupSummary = { runs: number; scenarioOk: number; metrics: Record<string, MetricStats>; limits: LimitTally[] };
export type CompareRow = { metric: string; a: number | undefined; b: number | undefined; delta?: number; pct?: number; noise?: number; verdict: "worse" | "better" | "≈" | "only one side" };
/** A run summary as compare reads it: summary.json, or a test's partial one. */
export type SummaryInput = Partial<PerfSummary>;

/** One line of host context: CPU idle across runs and how many runs are provisional. */
export function hostLine(summaries: readonly SummaryInput[]): string;
/** Per metric: median, MAD, min, max, n. Per limit: pass count over runs with data. */
export function summarizeGroup(summaries: readonly SummaryInput[]): GroupSummary;
/** The group screen as Markdown. */
export function renderGroup(label: string, summaries: readonly SummaryInput[], aggregate: GroupSummary): string;
/** Per metric: median A, median B, delta, and a noise-banded verdict; worst first. */
export function compareSummaries(a: readonly SummaryInput[], b: readonly SummaryInput[]): { runsA: number; runsB: number; rows: CompareRow[] };
export function compareDirs(dirA: string, dirB: string): string;
