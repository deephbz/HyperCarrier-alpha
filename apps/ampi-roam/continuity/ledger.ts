// Worker-owned intent, one current owner per conversation. A revision pins its provider thing and model.
// Never persist a live target or infer placement from a planner receipt.
import { isDeepStrictEqual } from "node:util";
import {
	evolveTable,
	int,
	json,
	obj,
	oneOf,
	opt,
	str,
	type P4Principal,
	type StoreSelf,
} from "@earendil-works/p4/v1";
import type { ConversationKey } from "@earendil-works/p4/v1/harness";
import { ampiPlugin } from "../plugin.ts";
import { Reading, ReadingV1, ReadingV2, Stored, StoredV1 } from "./contract.ts";
import type { Budget, Reading as Observation } from "./types.ts";

// K2.I8: after a managed compaction fails or its cost is unknown, automatic attempts stay off until the owner
// saves a new revision. Causes are fixed text: provider errors never reach people through this row.
export const LATCH_CAUSES = {
	fallback: "The planner failed, so native compaction ran once.",
	uncertain: "The planner outcome is unknown; it may have been charged.",
	native: "Native threshold compaction failed.",
} as const;
const Latch = obj({
	revision: int({ min: 0 }),
	task: int({ min: 0 }),
	source: oneOf("planner", "native"),
	cause: str({ max: 200 }),
});
export type Latch = { revision: number; task: number; source: "planner" | "native"; cause: string };
export type Row = { state: Stored; reading?: Observation; latch?: Latch };
const empty: Row = { state: { phase: "off", revision: 0 } };
const RowsV1 = ampiPlugin.table("continuity", {
	version: 1,
	key: ["conversation"],
	columns: {
		conversation: str<ConversationKey>(),
		record: json(obj({ state: StoredV1, reading: opt(ReadingV1) }), { version: 1 }),
	},
});
const RowsV2 = evolveTable(RowsV1, (t) =>
	t.json(
		"record",
		json(obj({ state: StoredV1, reading: opt(ReadingV1), latch: opt(Latch) }), {
			version: 2,
			migrate: (value) => value as Row,
		}),
	),
);

const record = obj({ state: Stored, reading: opt(ReadingV1), latch: opt(Latch) });
export const RowsV3 = evolveTable(RowsV2, t => t.json("record", json(record, { version: 3, migrate: value => value as Row })));
// A receipt under the server default is not an explicit choice. Never materialize inherited intent in Rows.
export const ReceiptsV1 = ampiPlugin.table("default-receipts", {
	version: 1, key: ["conversation"], columns: { conversation: str<ConversationKey>(), record: json(record, { version: 1 }) },
});

const carried = obj({ state: Stored, reading: opt(ReadingV2), latch: opt(Latch) });
export const RowsV4 = evolveTable(RowsV3, t => t.json("record", json(carried, { version: 4, migrate: value => value as Row })));
export const ReceiptsV2 = evolveTable(ReceiptsV1, t => t.json("record", json(carried, { version: 2, migrate: value => value as Row })));

const current = obj({ state: Stored, reading: opt(Reading), latch: opt(Latch) });
const Rows = evolveTable(RowsV4, t => t.json("record", json(current, { version: 5, migrate: value => value as Row })));
const Receipts = evolveTable(ReceiptsV2, t => t.json("record", json(current, { version: 3, migrate: value => value as Row })));

/** The latch in force: set for the current revision of an active budget. */
export function latched(row: Row): Latch | undefined {
	const { latch, state } = row;
	return latch && state.phase === "active" && latch.revision === state.revision ? latch : undefined;
}

/**
 * The latch-aware `Port.current`: the applied budget, none while latched, except to the task that tripped
 * the latch while it still runs, so that its one native fallback goes ahead.
 */
export function admit(row: Row, applied: boolean, running: ReadonlySet<number>): Budget | undefined {
	const { state, reading } = row;
	if (state.phase !== "active" || !applied || reading?.status === "uncertain") return;
	const latch = latched(row);
	if (latch && !running.has(latch.task)) return;
	return state.budget;
}

function intent({ target: _, ...state }: Stored): Stored {
	// Chord can round-trip absent fields as omitted rather than explicitly undefined.
	return JSON.parse(JSON.stringify(state));
}

export function transition(row: Row, expected: Stored, state: Stored): Row | undefined {
	if (!isDeepStrictEqual(intent(row.state), intent(expected))) return;
	const next = intent(state);
	if (next.revision === row.state.revision + 1 && next.phase !== "active") return { state: next };
	if (next.revision === row.state.revision && row.state.phase === "pending" && next.phase !== "pending")
		return { state: next };
	return;
}

export function observe(row: Row, revision: number, reading: Observation): Row | undefined {
	if (
		row.state.revision !== revision ||
		row.state.phase !== "active" ||
		row.state.budget?.revision !== revision ||
		row.reading?.status === "uncertain"
	)
		return;
	const { status } = reading;
	const cause = status === "fallback" || status === "uncertain" ? LATCH_CAUSES[status] : undefined;
	const latch =
		latched(row) ?? (cause ? { revision, task: reading.task, source: "planner" as const, cause } : undefined);
	return { state: row.state, reading, ...(latch && { latch }) };
}

/** A failed native threshold compaction while our override was the native policy trips the latch. */
export function latchNative(row: Row, task: number, trigger: string, attributable: boolean): Row | undefined {
	const { state } = row;
	if (!attributable || trigger !== "threshold" || state.phase !== "active" || !state.budget || latched(row))
		return;
	const latch: Latch = { revision: state.revision, task, source: "native", cause: LATCH_CAUSES.native };
	return { ...row, latch };
}

export function ledger(self: StoreSelf<P4Principal>, inherited = false) {
	const table = self.table(inherited ? Receipts : Rows);
	const cache = self.cache(table, { columns: ["conversation", "record"] });
	return {
		read: (conversation: ConversationKey): Row => cache.get({ conversation })?.record ?? empty,
		keys: () => Array.from(cache.rows(), (r) => r.conversation),
		subscribe: (notify: () => void) => cache.subscribe(notify),
		change(
			conversation: ConversationKey,
			change: (row: Row) => Row | undefined,
			ctx: Parameters<typeof table.get>[1],
		) {
			return self.tx(async (tx) => {
				const next = change((await tx.get(table, { conversation }))?.record ?? empty);
				if (!next) return false;
				tx.put(table, { conversation, record: next });
				return true;
			}, ctx);
		},
	};
}
