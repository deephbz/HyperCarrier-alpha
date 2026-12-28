// Diagnostics: one report on a session's compactions and its team, for the pane and for agents. Nothing here changes
// the session. A missing field is unknown; it is never zero or a guess. README.md says why each part is here.
import { arr, bool, described, int, lit, method, num, obj, oneOf, opt, Session, SessionId, type Static, str, union } from "@earendil-works/pi-roam/v1";
import { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { ampiPlugin } from "../plugin.ts";

export const LIMITS = {
	/** Compactions in one report, and the stored attempts one report looks through for them. */
	history: 10, attempts: 1000,
	/** Rows and agents of one report, and characters of a goal or note. */
	rows: 100, agents: 100, text: 600, summary: 60_000,
	/** A row that waits this long for an agent that does not work is reported. Shorter waits are normal. */
	graceMs: 120_000,
} as const;

const at = int({ min: 0 });
const tokens = int({ min: 0 });
/** ok: it works. attention: a problem below says what to do. unused: nothing happened yet. unknown: could not be read. */
export const Verdict = obj({ state: oneOf("ok", "attention", "unused", "unknown"), text: str() });
export type Verdict = Static<typeof Verdict>;
/** Something that is wrong now, what follows from it, and what to do. */
export const Problem = obj({ code: str(), text: str(), row: opt(str()), agent: opt(str()) });
export type Problem = Static<typeof Problem>;

export const Compaction = obj({
	id: int({ min: 1 }),
	startedAt: opt(at), endedAt: opt(at),
	why: oneOf("threshold", "manual", "overflow"),
	agentWaited: described(bool(), "true: the agent could not go on until it ended"),
	result: described(oneOf("running", "placed", "queued", "unused", "failed", "stopped"),
		"queued: written, and placed at the agent's next step; unused: written too late to fit the conversation"),
	reason: opt(str()),
	writer: described(oneOf("model", "pi-roam", "unknown"), "model: the conversation's own model; pi-roam: Pi Roam's own summarizer"),
	entry: opt(int({ min: 1 })),
	before: opt(described(tokens, "Size of the last request before the summary took its place")),
	after: opt(described(tokens, "Size of the first request after it")),
	cost: opt(num({ min: 0 })), cached: opt(described(num({ min: 0, max: 1 }), "Share of the writer's input read from the provider's cache")),
});
export type Compaction = Static<typeof Compaction>;

export const CompactionReport = obj({
	verdict: Verdict, problems: arr(Problem),
	conversation: ConversationKey, name: str(),
	now: obj({
		model: opt(str()), used: opt(tokens), startsAt: opt(described(tokens, "Compaction starts at this size")),
		limit: opt(described(tokens, "At this size the agent waits for a compaction")),
		enabled: opt(bool()),
		budget: opt(obj({ working: tokens, percent: num(), applied: opt(described(bool(), "Whether Pi Roam really compacts at it")), from: oneOf("this conversation", "server default") })),
	}),
	history: arr(Compaction),
	nothingToDo: described(int({ min: 0 }), "Attempts that ended without writing anything, among those looked at"),
	before: opt(described(int({ min: 1 }), "Pass back to read older compactions")),
});
export type CompactionReport = Static<typeof CompactionReport>;

export const Agent = obj({
	name: str(), conversation: ConversationKey, swarm: str(),
	run: oneOf("working", "idle", "failed", "stopped"), reason: opt(str()),
	lastAt: opt(at), used: opt(tokens), ledger: bool(), unread: opt(described(int({ min: 1 }), "Messages it reads at its next step")),
});
export type Agent = Static<typeof Agent>;
export const Row = obj({
	swarm: str(), key: str(), version: int({ min: 1 }), state: oneOf("open", "doing", "blocked", "done", "failed"), owner: opt(str()),
	goal: str(), note: str(), waitsFor: arr(str()), updatedAt: at, updatedBy: str(),
	stuck: opt(described(str(), "Why nothing moves it")),
});
export type Row = Static<typeof Row>;
export const TeamReport = obj({
	verdict: Verdict, problems: arr(Problem),
	main: opt(oneOf("working", "idle", "failed", "stopped")),
	agents: arr(Agent), rows: arr(Row), leftOut: opt(described(int({ min: 1 }), "Rows and agents not shown")),
	status: opt(described(obj({ everyMinutes: num(), paused: bool(), nextAt: opt(at) }), "The team status that main gets while rows are unfinished")),
});
export type TeamReport = Static<typeof TeamReport>;

/** Present while the main agent rests on a failure that passes by itself (../retry). */
export const RetryReport = obj({
	state: described(oneOf("waiting", "gave up"), "waiting: the main agent goes on by itself; gave up: somebody has to write to it"), text: str(),
	tries: described(int({ min: 0 }), "Attempts made since it last made progress"), limit: int({ min: 1 }), nextAt: opt(at),
});
export type RetryReport = Static<typeof RetryReport>;

export const Report = obj({ status: lit("ok"), at, main: ConversationKey, retry: opt(RetryReport), compaction: opt(CompactionReport), team: opt(TeamReport) });
export type Report = Static<typeof Report>;
export const Ask = obj({ conversation: opt(ConversationKey), before: opt(int({ min: 1 })) });
export type Ask = Static<typeof Ask>;
export const Summary = obj({ status: lit("ok"), text: opt(str()), clipped: bool() });
export type Summary = Static<typeof Summary>;
const Which = obj({ conversation: ConversationKey, id: int({ min: 1 }) });

export const Diagnostics = ampiPlugin.remote("diagnostics", {
	version: 1, params: { session: SessionId }, hostAddress: ({ session }) => Session({ session }), admission: obj({}),
	// Moves after the session changed, so a reader asks again and never polls.
	state: { revision: int({ min: 0 }) },
	methods: { report: method(Ask, Report), summary: method(Which, Summary) },
	ticks: { read: { gives: ["revision", "report", "summary"] } },
});

export const Refused = obj({ status: lit("refused"), code: str(), reason: str() });
export type Refused = Static<typeof Refused>;
export const ToolInput = obj({
	session: opt(described(SessionId, "Another session, by id. Left out: your own")),
	conversation: opt(described(ConversationKey, "Whose compactions. Left out: the main conversation, or yours if you are a subagent")),
	before: opt(described(int({ min: 1 }), "Older compactions: the before that a report gave you")),
	compaction: opt(described(int({ min: 1 }), "Only the summary text that this compaction (its id) wrote")),
});
export type ToolInput = Static<typeof ToolInput>;
export const ToolResult = union([Refused, Report, Summary]);
export type ToolResult = Static<typeof ToolResult>;
