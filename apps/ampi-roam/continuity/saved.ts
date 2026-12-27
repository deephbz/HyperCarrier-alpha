// Purpose: read the budgets that earlier versions saved. A budget is the owner's choice for a session that may run for
// weeks, so an update keeps it. Scope: the frozen shapes of the `continuity` table, versions 1 to 5, and the step to 6.
// Never edit a shape here: Chord compares it with the recorded one. A new version is one more `evolveTable`.
import { arr, bool, evolveTable, int, json, num, obj, oneOf, opt, type Static, str } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { ampiPlugin } from "../plugin.ts";
import { Stored } from "./contract.ts";

const n = int({ min: 0, max: Number.MAX_SAFE_INTEGER });
const actual = { provider: str(), model: str(), capacity: n, reserve: n };
const Budget = obj({ ...actual, working: n, percent: n, keepset: bool(), trigger: n, backgroundTokens: n, revision: n });
const reading = {
	status: oneOf("planned", "fallback", "declined", "uncertain"), task: n, firstKept: n, cause: opt(str()),
	kept: arr(n), dropped: arr(n), prefixMatched: bool(),
	prompt: opt(n), cacheRead: opt(n), cacheWrite: opt(n), output: opt(n), cost: opt(num()),
};
const carried = { ...reading, carried: opt(arr(n)) };
const timed = { ...carried, offered: opt(n), installed: opt(n), firstTokenMs: opt(n), durationMs: opt(n) };
const target = { ...actual, keepRecent: n, enabled: bool(), own: opt(str()) };
const facts = { revision: n, phase: oneOf("off", "pending", "active", "conflict"), budget: opt(Budget), cause: opt(str()) };
const StateV1 = obj({ ...facts, target: opt(obj(target)), baseline: opt(str()) });
const StateV3 = obj({
	...facts,
	target: opt(obj({ ...target, native: opt(obj({ reserve: n, backgroundTokens: n })) })),
	baseline: opt(str()), follow: opt(bool()), native: opt(Budget),
});
const Latch = obj({ revision: int({ min: 0 }), task: int({ min: 0 }), source: oneOf("planner", "native"), cause: str({ max: 200 }) });
const V5 = obj({ state: StateV3, reading: opt(obj(timed)), latch: opt(Latch) });

/** The choice alone: what a planner did or which results it kept no longer exists. */
function choice(old: unknown): Stored {
	const { target: _, budget, native, baseline, ...state } = (old as Static<typeof V5>).state;
	const plain = ({ keepset: _, ...rest }: Static<typeof Budget>) => rest;
	const before = baseline === undefined ? undefined : JSON.parse(baseline);
	if (before) delete before.pinned;
	return {
		...state,
		...(budget && { budget: plain(budget) }),
		...(native && { native: plain(native) }),
		...(before && { baseline: JSON.stringify(before) }),
	};
}

const RowsV1 = ampiPlugin.table("continuity", {
	version: 1,
	key: ["conversation"],
	columns: { conversation: str<ConversationKey>(), record: json(obj({ state: StateV1, reading: opt(obj(reading)) }), { version: 1 }) },
});
const same = <T>(value: unknown) => value as T;
const RowsV2 = evolveTable(RowsV1, (t) => t.json("record", json(obj({ state: StateV1, reading: opt(obj(reading)), latch: opt(Latch) }), { version: 2, migrate: same })));
const RowsV3 = evolveTable(RowsV2, (t) => t.json("record", json(obj({ state: StateV3, reading: opt(obj(reading)), latch: opt(Latch) }), { version: 3, migrate: same })));
const RowsV4 = evolveTable(RowsV3, (t) => t.json("record", json(obj({ state: StateV3, reading: opt(obj(carried)), latch: opt(Latch) }), { version: 4, migrate: same })));
export const RowsV5 = evolveTable(RowsV4, (t) => t.json("record", json(V5, { version: 5, migrate: same })));

/** One choice per conversation, now. */
export const Rows = evolveTable(RowsV5, (t) => t.json("record", json(Stored, { version: 6, migrate: choice })));
