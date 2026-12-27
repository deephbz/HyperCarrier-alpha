// Reach: an agent reads another session's committed entries and places attributed inputs there. Pull-based reads,
// bidirectional sends, no owner grant per message, no task or Inbox identity. A refusal is a value the agent can read.
import { arr, bool, int, lit, method, nullable, obj, oneOf, opt, Server, Session, SessionId, type Static, str, union } from "@earendil-works/pi-roam/v1";
import { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { ToolInput as DiagnosticsInput, ToolResult as DiagnosticsResult } from "../diagnostics/contract.ts";
import { ampiPlugin } from "../plugin.ts";

export const LIMITS = {
	/** Claimed sends per directed pair (caller session -> target session) in a rolling window. */
	sends: 30, windowMs: 600_000,
	/** JSON bytes of one read's rows. */
	bytes: 65_536,
	/** Rows per read; raw entries per native page; native pages one filtering read may scan. */
	limit: 100, pageSize: 100, scanPages: 5,
	/** Characters of text per row by view; `single` is the budget a small `limit` shares instead. */
	clip: { rarebit: 4000, log: 1000, tools: 1000 }, single: 16_000,
	sessions: 100, text: 16_384, requestId: 120,
	/** How long a send's ledger row is kept: the idempotency horizon, which also covers the rate window. */
	retainMs: 86_400_000,
	/** Characters of the sender label's session title and conversation name. */
	title: 60, conversationName: 40,
} as const;

export const View = oneOf("rarebit", "log", "tools");
export type View = Static<typeof View>;
export const Refused = obj({
	status: lit("refused"), code: oneOf("caller", "target", "conversation", "rate", "request"), reason: str(),
	requestId: opt(str()), retryAfterMs: opt(int({ min: 0 })),
});
export type Refused = Static<typeof Refused>;
const endpoint = obj({ session: SessionId, conversation: ConversationKey });

export const SessionsResult = union([Refused, obj({
	status: lit("ok"), truncated: bool(),
	sessions: arr(obj({
		session: SessionId, name: str(), project: nullable(str()), folder: nullable(str()), activity: str(), touchedAt: int(),
		main: ConversationKey, workers: arr(obj({ name: str(), conversation: ConversationKey, run: oneOf("idle", "busy", "failed", "stopped") })),
	})),
})]);
export type SessionsResult = Static<typeof SessionsResult>;

const read = {
	session: SessionId, conversation: opt(ConversationKey), view: View,
	before: opt(int({ min: 1 })), calls: opt(int({ min: 1 })), limit: int({ min: 1, max: LIMITS.limit }),
};
export const ReadInput = obj(read);
/** Every row cites its source: `entry` in conversation `origin` (a fork shows its parent's entries). */
export const Row = obj({
	entry: int({ min: 1 }), origin: str(), kind: str(), time: nullable(int()), label: str(), text: str(), clipped: bool(),
	// `agent`: an input another session's agent placed (a reach message): said to this agent, by neither a person nor itself.
	role: opt(oneOf("user", "assistant", "agent")), author: opt(str()),
	part: opt(oneOf("call", "result")), tool: opt(str()), callId: opt(str()), error: opt(bool()),
});
export type Row = Static<typeof Row>;
const window = {
	rows: arr(Row), scanned: int({ min: 0 }), more: bool(), before: opt(int({ min: 1 })), truncated: bool(),
	stop: oneOf("limit", "start", "scan", "bytes"),
	/** Set when entry `before - 1` alone exceeded `limit`: its first `calls` rows are unread. Pass back with `before`. */
	calls: opt(int({ min: 1 })),
};
export const Window = obj(window);
export type Window = Static<typeof Window>;
export const ReadResult = union([Refused, obj({ status: lit("ok"), session: SessionId, conversation: ConversationKey, view: View, ...window })]);
export type ReadResult = Static<typeof ReadResult>;

const send = {
	session: SessionId, conversation: opt(ConversationKey), text: str({ min: 1, max: LIMITS.text }),
	requestId: str({ min: 1, max: LIMITS.requestId }), whenBusy: oneOf("followUp", "steer"),
};
export const SendInput = obj(send);
/** Accepted: the input is placed, not processed. Uncertain: placement unknown; call again with the same requestId. */
export const SendResult = union([Refused, obj({ status: oneOf("accepted", "uncertain"), requestId: str(), target: endpoint })]);
export type SendResult = Static<typeof SendResult>;

// Only the trusted worker tool supplies the calling conversation; the worker principal supplies the session.
const caller = { caller: ConversationKey };
export const ReachAgent = ampiPlugin.remote("reach-agent", {
	version: 1, params: {}, admission: obj({}), hostAddress: () => Server(),
	methods: {
		sessions: method(obj(caller), SessionsResult),
		read: method(obj({ ...read, ...caller }), ReadResult),
		send: method(obj({ ...send, ...caller }), SendResult),
		/** Another session's diagnostics (../diagnostics), under the same rules as `read`. */
		diagnose: method(obj({ input: DiagnosticsInput, ...caller }), DiagnosticsResult),
	},
});
/** Server only: whether this session's Durable committed the input an agent author placed under `requestId`. */
export const ReachProbe = ampiPlugin.remote("reach-probe", {
	version: 1, params: { session: SessionId }, hostAddress: ({ session }) => Session({ session }), admission: obj({}),
	methods: { admitted: method(obj({ conversation: ConversationKey, source: SessionId, requestId: str() }), bool()) },
});

/** The board's aggregate for the signed-in owner: registered, unarchived subagents per readable session. No content. */
export const ReachOverview = ampiPlugin.remote("reach-overview", {
	version: 1, params: {}, admission: obj({}), hostAddress: () => Server(),
	methods: { workers: method(obj({}), obj({ truncated: bool(), sessions: arr(obj({ session: SessionId, workers: int({ min: 0 }) })) })) },
});

export const durableRequest = (caller: ConversationKey, requestId: string) => `hc.ampi.reach:${caller}:${requestId}`;
const short = (text: string, max: number) => text.length <= max ? text : `${text.slice(0, max - 1)}…`;
/** The sender as the recipient and the owner see it: `<session title> · <subagent name or Main>`, bounded. */
export function authorName(source: SessionId, title: string | undefined, conversation: string | undefined) {
	return `${short(title?.trim() || source.slice(0, 8), LIMITS.title)} · ${short(conversation?.trim() || "Main", LIMITS.conversationName)}`;
}

/** Cuts at `max` characters with a visible mark; the flag and the mark always travel together. */
export function clip(text: string, max: number): { text: string; clipped: boolean } {
	if (text.length <= max) return { text, clipped: false };
	let cut = Math.max(0, max);
	const last = text.charCodeAt(cut - 1);
	if (last >= 0xd800 && last <= 0xdbff) cut--;
	return { text: `${text.slice(0, cut)}\n… [clipped: showing ${cut} of ${text.length} chars]`, clipped: true };
}
