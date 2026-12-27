// Budget intent belongs to one conversation. The worker reports whether the native setting actually matches it.
import {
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
} from "@earendil-works/pi-roam/v1";
import { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { ampiPlugin } from "../plugin.ts";
const address = { session: SessionId, conversation: ConversationKey };
const n = int({ min: 0, max: Number.MAX_SAFE_INTEGER });
const pin = { provider: str(), model: str() };
const actual = { ...pin, capacity: n, reserve: n };
const choice = { working: n, percent: n };
export const Budget = obj({ ...actual, ...choice, trigger: n, backgroundTokens: n, revision: n });
const facts = {
	revision: n,
	phase: oneOf("off", "pending", "active", "conflict"),
	budget: opt(Budget),
	cause: opt(str()),
	target: opt(obj({
		...actual, keepRecent: n, enabled: bool(), own: opt(str()),
		native: opt(obj({ reserve: n, backgroundTokens: n })),
	})),
};
export const Stored = obj({ ...facts, baseline: opt(str()), follow: opt(bool()), native: opt(Budget) });
export type Stored = Static<typeof Stored>;
// Zero means no server default. A revision fences stale owner edits.
export const DefaultValue = obj({ revision: n, working: int({ min: 0, max: 90_000_000_000_000 }) });
export type DefaultValue = Static<typeof DefaultValue>;
export const BudgetDefault = ampiPlugin.remote("budget-default", {
	version: 1, params: {}, hostAddress: () => Server(), admission: obj({}), state: { current: DefaultValue },
});
export const Receipt = obj({ failed: opt(bool()), prompt: n, cacheRead: n, cost: num() });
export const Status = obj({
	serverDefault: opt(DefaultValue),
	inherited: opt(bool()),
	...facts,
	last: opt(Receipt),
	ready: bool(),
	applied: bool(),
});
export type Status = Static<typeof Status>;
const worker = {
	version: 2,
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
	version: 2,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	methods: { apply: method(Change, obj({ ok: bool(), message: str() })), setDefault: method(DefaultValue, bool()) },
});
/** A session's worker asks the server to move an active budget to the model that the conversation uses now. */
export const BudgetMove = ampiPlugin.remote("budget-move", {
	version: 1, params: {}, hostAddress: () => Server(), admission: obj({}),
	methods: { move: method(obj({ conversation: ConversationKey }), bool()) },
});
