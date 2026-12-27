export type Target = { provider: string; model: string };
export type Budget = Target & {
	working: number;
	percent: number;
	capacity: number;
	reserve: number;
	trigger: number;
	backgroundTokens: number;
	revision: number;
};
/** The last compaction turn. `failed`: it gave no summary, so Pi Roam's own summarizer ran. Not proof of placement. */
export type Receipt = { failed?: boolean; prompt: number; cacheRead: number; cost: number };
