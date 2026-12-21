// The live worker supplies conversation-scoped policy and reads. A planner result is not placement evidence.
import type { Context } from "@earendil-works/p4/v1";
import type {
	CompactionHooks,
	ContextView,
} from "@earendil-works/p4/v1/worker";
export type Cut = Parameters<CompactionHooks["beforeCompact"]>[0];
export type Target = { provider: string; model: string };
export type Budget = Target & {
	working: number;
	percent: number;
	capacity: number;
	reserve: number;
	trigger: number;
	backgroundTokens: number;
	revision: number;
	keepset: boolean;
};
export type Reading = {
	status: "planned" | "fallback" | "declined" | "uncertain";
	task: number;
	firstKept: number;
	cause?: string;
	kept: number[];
	carried?: number[];
	offered?: number;
	installed?: number;
	firstTokenMs?: number;
	durationMs?: number;
	dropped: number[];
	prefixMatched: boolean;
	prompt?: number;
	cacheRead?: number;
	cacheWrite?: number;
	output?: number;
	cost?: number;
};
export type Estimate = Target & { capacity: number; overhead: number };
export type Port = {
	estimate?(id: number, estimate: Estimate): void;
	current(id: number): Budget | undefined;
	report(id: number, reading: Reading, revision: number): Promise<void>;
	context(id: number, ctx: Context): Promise<ContextView | undefined>;
};
