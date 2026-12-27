// Swarm: the subagents whose names share a prefix (`audit/api`, `audit/web`) share one ledger. A name without a slash
// is a swarm of one. A refusal is a value the agent can read. README.md says why each part is here.
import { arr, bool, described, int, lit, nullable, num, obj, oneOf, opt, type Static, str, union } from "@earendil-works/pi-roam/v1";

/** Characters of a goal and of a note a read shows unless it names the row's key. */
export const CLIP = 240;
/** Characters of a goal and of a note in the message about a change to one row. */
export const LONG = 8_000;
/** Characters of one message that the ledger sends by itself. A message above the model's window would stop its agent for good. */
export const MESSAGE = 24_000;
/** Minutes between two looks of the main agent at unfinished work, until it chooses its own (provisional). */
export const STATUS_MINUTES = 10;

export const State = oneOf("open", "doing", "blocked", "done", "failed");
export type State = Static<typeof State>;

const Swarm = described(str({ min: 1, max: 201 }), "Main only. The shared name prefix, such as audit/, or the full name of a subagent without a slash");
const Key = str({ pattern: "^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$" });
const version = int({ min: 1 });

export const ReadInput = obj({
	swarm: opt(Swarm),
	keys: opt(described(arr(Key), "Only these rows, with their full goal and note")),
});
export type ReadInput = Static<typeof ReadInput>;

const Change = obj({
	key: described(Key, "The row's short name, unique in the swarm"),
	version: opt(described(version, "Left out: a new row. Given: change the row, which must still be at this version")),
	goal: opt(described(str({ min: 1 }), "What must be true at the end. Required for a new row")),
	owner: opt(described(nullable(str({ min: 1, max: 200 })), "Full name of a subagent in this swarm, or main; null: nobody. Left out: stays as it is")),
	state: opt(State),
	note: opt(described(str(), "The result so far, or why it is blocked or failed. Put long results in a file and name it here")),
	needs: opt(described(arr(Key), "Rows of this swarm that must be done first. Replaces the list")),
	remove: opt(described(lit(true), "Delete the row")),
});
export type Change = Static<typeof Change>;
export const WriteInput = obj({ swarm: opt(Swarm), rows: arr(Change, { min: 1 }) });
export type WriteInput = Static<typeof WriteInput>;

export const StatusInput = obj({
	minutes: described(num({ min: 0 }), "Time between two status messages, for the whole session. 0: none until you next write to a task ledger"),
});
export type StatusInput = Static<typeof StatusInput>;

export const RowView = obj({
	key: str(), version, goal: str(), owner: nullable(str()), yours: described(bool(), "Whether you are the owner"), state: State, note: str(), needs: arr(str()),
	waitsFor: opt(described(arr(str()), "The needs that are not done yet")),
	createdBy: str(), updatedBy: str(), updatedAt: int(), clipped: opt(lit(true)),
});
export type RowView = Static<typeof RowView>;

export const Refused = obj({
	status: lit("refused"), code: oneOf("caller", "swarm", "version", "owner", "schema"), reason: str(),
	/** The row as it is now, when the write named an old version or none; long texts clipped. */
	row: opt(RowView),
});
export type Refused = Static<typeof Refused>;

export const ReadResult = union([Refused, obj({
	status: lit("ok"), you: str(),
	swarms: arr(obj({
		swarm: str(), rows: arr(RowView),
		members: arr(obj({
			name: str(), working: bool(), failed: opt(described(str(), "Why its last run ended without an answer")),
			ledger: described(bool(), "false: its tools leave the task ledger out"),
		})),
	})),
})]);
export type ReadResult = Static<typeof ReadResult>;

export const WriteResult = union([Refused, obj({
	status: lit("ok"), swarm: str(),
	rows: arr(obj({ key: str(), version: nullable(version), owner: described(nullable(str()), "Whose row it is now"), yours: described(bool(), "Whether you are the owner") })),
	told: described(arr(str()), "Agents told at once. Main hears of finished rows in its status"),
	ready: described(arr(str()), "Rows whose needs are all done because of this change"),
})]);
export type WriteResult = Static<typeof WriteResult>;

export const StatusResult = union([Refused, obj({ status: lit("ok"), minutes: num() })]);
export type StatusResult = Static<typeof StatusResult>;
