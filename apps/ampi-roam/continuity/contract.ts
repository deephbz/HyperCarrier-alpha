// Budget intent belongs to one conversation. The worker reports whether the native setting actually matches it.
import {
	arr,
	bool,
	int,
	method,
	num,
	obj,
	oneOf,
	opt,
	Server,
	Session,
	SessionId,
	type Static,
	str,
} from "@earendil-works/p4/v1";
import { ConversationKey } from "@earendil-works/p4/v1/harness";
import { ampiPlugin } from "../plugin.ts";
const address = { session: SessionId, conversation: ConversationKey };
const n = int({ min: 0, max: Number.MAX_SAFE_INTEGER });
const pin = { provider: str(), model: str() };
const actual = { ...pin, capacity: n, reserve: n };
const choice = { working: n, percent: n, keepset: bool() };
export const Budget = obj({
	...actual,
	...choice,
	trigger: n,
	backgroundTokens: n,
	revision: n,
});
const reading = {
	status: oneOf("planned", "fallback", "declined", "uncertain"),
	task: n,
	firstKept: n,
	cause: opt(str()),
	kept: arr(n),
	dropped: arr(n),
	prefixMatched: bool(),
	prompt: opt(n),
	cacheRead: opt(n),
	cacheWrite: opt(n),
	output: opt(n),
	cost: opt(num()),
};
export const ReadingV1 = obj(reading);
const readingV2 = { ...reading, carried: opt(arr(n)) };
export const ReadingV2 = obj(readingV2);
export const Reading = obj({ ...readingV2, offered: opt(n), installed: opt(n), firstTokenMs: opt(n), durationMs: opt(n) });
const factsV1 = {
	revision: n,
	phase: oneOf("off", "pending", "active", "conflict"),
	budget: opt(Budget),
	cause: opt(str()),
	target: opt(
		obj({ ...actual, keepRecent: n, enabled: bool(), own: opt(str()) }),
	),
};
export const StoredV1 = obj({ ...factsV1, baseline: opt(str()) });
const facts = { ...factsV1, target: opt(obj({ ...actual, keepRecent: n, enabled: bool(), own: opt(str()),
	native: opt(obj({ reserve: n, backgroundTokens: n })),
})) };
export const Stored = obj({ ...facts, baseline: opt(str()), follow: opt(bool()), native: opt(Budget) });
export type Stored = Static<typeof Stored>;
// Zero means no server default. A revision fences stale owner edits and inherited planner receipts.
export const DefaultValue = obj({ revision: n, working: int({ min: 0, max: 90_000_000_000_000 }) });
export type DefaultValue = Static<typeof DefaultValue>;
export const BudgetDefault = ampiPlugin.remote("budget-default", {
	version: 1, params: {}, hostAddress: () => Server(), admission: obj({}), state: { current: DefaultValue },
});
export const Status = obj({
	// Last matching request in this live worker. Not part of persisted intent or the revision.
	overhead: opt(n),
	serverDefault: opt(DefaultValue),
	inherited: opt(bool()),
	...facts,
	reading: opt(Reading),
	ready: bool(),
	applied: bool(),
	// Automatic attempts are paused after a failure until the owner applies or resets.
	disarmed: opt(obj({ cause: str(), task: int(), source: oneOf("planner", "native") })),
});
export type Status = Static<typeof Status>;
const worker = {
	version: 1,
	params: address,
	hostAddress: ({ session }: { session: SessionId }) => Session({ session }),
	admission: obj({}),
};
export const BudgetStatus = ampiPlugin.remote("budget-status", {
	...worker,
	state: { snapshot: Status },
	ticks: { read: { gives: ["snapshot"] } },
});
export const BudgetWriter = ampiPlugin.remote("budget-writer", {
	...worker,
	methods: {
		read: method(obj({}), Stored),
		save: method(obj({ expected: Stored, state: Stored }), bool()),
	},
});
export const Change = obj({
	...address,
	revision: n,
	mode: opt(oneOf("native", "follow")),
	next: opt(obj({ ...actual, ...choice })),
});
export type Change = Static<typeof Change>;
export const BudgetControl = ampiPlugin.remote("budget-control", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	methods: { apply: method(Change, obj({ ok: bool(), message: str() })), setDefault: method(DefaultValue, bool()) },
});
