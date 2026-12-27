// What a minute of each engine costs at list price, and of GPT Live as a share of a ChatGPT plan's limits.
// Published by OpenAI (December 2026): $0.05 or 1.25 credits a minute, and no five-hour limit on Pro.
// Not published: how large a plan's limits are. The Plus sizes are estimated from the use of one
// account. The Pro 100 size assumes a weekly limit five times Plus's, as its price is.

/** Gemini: Google's list prices, December 2026. Duplex's reasoning tokens come on top; 4 Live is billed by tokens, so it is an estimate. */
export const ENGINES = [
	{ engine: "live", seconds: "liveSeconds", dollarsPerMinute: 0.05 },
	{ engine: "duplex", seconds: "duplexSeconds", dollarsPerMinute: 0.09 },
	{ engine: "gemini4", seconds: "gemini4Seconds", dollarsPerMinute: 0.02 },
] as const;
const CREDITS_PER_MINUTE = 1.25;
const PLUS_FIVE_HOURS = 160;
const PLUS_WEEK = 1_070;

export const PLANS = [
	{ plan: "plus", fiveHours: PLUS_FIVE_HOURS, week: PLUS_WEEK },
	{ plan: "pro100", fiveHours: undefined, week: PLUS_WEEK * 5 },
] as const;

/** The share of a limit of `credits` that `seconds` of GPT Live take, in percent. */
export const percentOf = (seconds: number, credits: number) => ((seconds / 60) * CREDITS_PER_MINUTE * 100) / credits;
