// ampi/1: the wire protocol between the hub's Pi Hosts and render-only clients. Frames are JSON objects, one per
// message on WebSockets. The Host is the only authority; clients send requests and apply view deltas.

import type { Spend } from "./spend.ts";
import type { Op } from "@earendil-works/chord/delta";
import type { HostState } from "./hosts.ts";
import type { ModelChoice } from "./models.ts";
import type { SearchResult } from "./search.ts";
import type { ArcValue } from "./arc.ts";
export type { ArcValue, ArcReceipt, ArcWork, Claim, Cite, Bullet, Chapter, ChapterSummary, Point, BuildRecord, UsageSeries } from "./arc.ts";
import type { TimelineValue } from "./timeline.ts";
import type { RarebitValue } from "../pi/views/rarebit.ts";
import type { RarebitSide } from "./rarebit.ts";
import type { TeamValue } from "./team.ts";

export const PROTOCOL = "ampi/1";

/** Browser → hub frames: node frames addressed to one host, plus hub operations. */
export type BrowserFrame =
	/** The page's first frame: the build of the hub that served it (`<meta name="ampi-build">`). */
	| { t: "hello"; build?: string }
	| { t: "req"; id: number; host: string; op: string; args?: unknown }
	| { t: "sub"; sid: number; host: string; topic: Topic }
	| { t: "unsub"; sid: number }
	| { t: "hub"; id: number; op: string; args?: Record<string, unknown> };

/**
 * Request from a client. `id` is unique per connection; the response echoes it. On the wire `op` is any string: the
 * receiver declares what it serves (`Ops`, `HubOps`) and refuses the rest with `unsupported`.
 */
export type RequestFrame = { t: "req"; id: number; op: string; args?: unknown };
export type ResponseFrame<V = unknown> =
	| { t: "res"; id: number; ok: true; value?: V }
	| { t: "res"; id: number; ok: false; error: { code: string; message: string; pane?: string; matches?: string[]; skew?: "page"; detail?: string; command?: string } };

/** Open a subscription to a topic; the node answers with one `snap` and then `ops` frames until `unsub`. */
export type SubscribeFrame = { t: "sub"; sid: number; topic: Topic };
export type UnsubscribeFrame = { t: "unsub"; sid: number };
export type SnapshotFrame<V = unknown> = { t: "snap"; sid: number; value: V };
/** `n` counts ops frames since the snapshot (1, 2, …); a gap means the replica diverged and must resubscribe. */
export type OpsFrame = { t: "ops"; sid: number; n: number; ops: readonly Op[] };
/** Final: the node closed the subscription; no frame follows for this `sid`. */
export type SubscriptionEndFrame = { t: "end"; sid: number; reason: string };
/**
 * Not final: the topic has no value yet (a Session the Host does not list). The subscription stays open, and a `snap`
 * follows when the value appears. `reason` says what the reader sees meanwhile.
 */
export type SubscriptionPendingFrame = { t: "pending"; sid: number; reason: string };

export type Topic =
	| { kind: "threads" }
	| { kind: "thread"; threadId: string }
	| { kind: "node" }
	/** A hub-side view of a Pi Host (src/pi/views): `view` names it; `threadId` scopes it to one Session. */
	| ViewTopic
	| ExtraTopics[keyof ExtraTopics];

export type ClientFrame = RequestFrame | SubscribeFrame | UnsubscribeFrame | { t: "ping" };
/** What a host link emits, with its op results `R` and topic values `V`. */
export type HostFrame<R = unknown, V = unknown> =
	| ResponseFrame<R>
	| SnapshotFrame<V>
	| OpsFrame
	| SubscriptionEndFrame
	| SubscriptionPendingFrame
	| { t: "pong" };
/** A Pi Host's frames: every value is a declared op result or topic value. */
export type PiHostFrame = HostFrame<OpResult, PiTopicValue>;

export type NodeInfo = {
	/** Stable per storage: survives restarts. */
	nodeId: string;
	hostname: string;
	platform: string;
	user: string;
	home: string;
	version: string;
	pid: number;
	startedAt: number;
	storage: string;
};

/** Execution activity of a thread, derived from committed pi.live and pi.inbox (P5: one axis only). */
export type Activity = "idle" | "thinking" | "streaming" | "tools" | "retrying" | "compacting" | "waiting";

/**
 * The thread backends this build serves, as a key set. Main registers `pi`; the durable line adds its backend by
 * interface augmentation in src/shared/protocol-durable.ts. A key here never changes a Pi type.
 */
export interface BackendNames {
	pi: true;
}

/** One row of the thread index, as clients see it. */
export interface ThreadSummary {
	id: string;
	title: string;
	cwd: string;
	createdAt: number;
	updatedAt: number;
	kind: "thread" | "worker" | "subagent" | "fork";
	parentId?: string;
	/** Team this thread leads or works for, when any. */
	team?: { teamId: string; role: "lead" | "worker"; worker?: string };
	archived?: boolean;
	model?: string;
	activity: Activity;
	queued: number;
	/** Pi backend: a relaunch from this hub runs now (thread.relaunch). */
	relaunching?: boolean;
	/** Last generation failure that ended a run; cleared by the next successful answer. */
	lastError?: string;
	/** Rarebit Summary status projection (C4), node Sessions only; undefined means unknown. */
	rarebit?: { status: string; reason?: string; asOf: number; fresh: boolean };
	/** Cited Arc assessment; never runtime or Task state. */
	arc?: { needsYou: number; oldestAt?: string; stale: number };
	/** Positive evidence from other authorities that the owner is needed (for example a blocked or failed Task). */
	closed?: { at: number; by: string };
	attention?: { source: string; reason: string }[];
	costUsd: number;
	/** The cost figure with what it leaves out under the one spend rule (trace-analytics spend.mjs spendLabel). */
	spendLabel?: string;
	/** The figure behind `spendLabel` and the classes it counts, so a view can sum Sessions across backends. */
	spend: Spend;
	contextTokens?: number;
	contextWindow?: number;
	workingBudget?: number;
	/** Pi backend: percent of the latest assistant prompt read from cache. */
	cacheHit?: number;
	/** The newest user/assistant prose, at most 160 characters, for the sidebar. */
	preview?: string;
	/**
	 * The Host lists this Session by identity only while it re-derives it, after an upgrade changed the derivation or
	 * when no head was saved (HostBase.upgrade). The title is the cwd basename and short id; the derived fields are
	 * absent, `costUsd` is 0, and `spend` counts no class (unreadSpend), so a total over the row reads as partial.
	 * Indexed reads refuse with `indexing` until the mark clears.
	 */
	updating?: true;
	/** Pi backend: Host-qualified citation of the Session (`<host>/pi:<id>`). */
	ref?: string;
	/**
	 * Pi backend: where the terminal carrier shows this Session. Auxiliary layout, not identity. The fields name the
	 * generic levels of CarrierLayout: `workspace` is the group (a Rex session), `tab` the window, `pane` the target
	 * (a Rex block ID), `paneLabel` the target's label as the carrier shows it.
	 */
	location?: { workspace?: string; workspaceLabel?: string; tab?: string; tabLabel?: string; pane?: string; paneLabel?: string };
	/** Pi backend: a pane or the control extension runs this Session now. */
	live?: boolean;
	/** Pi backend: actions go through the control extension (admission evidence), not keys. */
	control?: boolean;
	/** The Session takes images in a message, under its carrier's limits. Absent: it takes none. */
	images?: ImageLimits;
}

/**
 * A carrier's image limits for one message, in the units it checks (base64 characters as sent). The carrier owns
 * them and the Composer admits files only against them: Pi's from pi-hc-control `IMAGE_LIMITS`, the AmPi node's
 * from its submit check. A missing per-image or total limit means the carrier sets none.
 */
export type ImageLimits = { count: number; types: string[]; perImageBase64?: number; totalBase64?: number };

/**
 * The attention a Pi Session raises when it waits on its owner in its terminal: a question, a permission or a login
 * dialog. Pi reports it (pi-hc-control activity, or Rex program status); the Host adds it to the row.
 */
export const NEEDS_INPUT = { source: "carrier", reason: "needs input" } as const;
/** Whether a row's attention says Pi waits on its owner. Hubs before the carrier seam sent the source `Herdr`. */
export const needsInput = (attention: readonly { source: string; reason: string }[] | undefined): boolean =>
	Boolean(attention?.some((a) => (a.source === NEEDS_INPUT.source || a.source === "Herdr") && a.reason === NEEDS_INPUT.reason));

/**
 * The terminal carrier's group → window → target order on a Pi Host (on Rex: session → window → block). The field
 * names are the wire's, kept from the first carrier: `workspaces` are groups, `tabs` windows, `panes` target IDs.
 */
export type CarrierLayout = { workspaces: { id: string; label?: string; tabs: { id: string; label?: string; panes: string[] }[] }[] };

/** A Pi Session's thread id: `pi:` and the Session id. The threads map declares its keys with it. */
export type PiThreadId = `pi:${string}`;
export const isPiThreadId = (id: string): id is PiThreadId => id.startsWith("pi:");
/**
 * What a Pi Host's list does not know yet. `indexing`: the working set has not initialized, so the list holds saved
 * state only and an empty list proves no absence. `listing`: no agents list since the Host connected, so no row has
 * liveness or a pane yet. `updating`: the startup refresh of saved copies still runs.
 */
export interface ThreadsState { threads: { [id: PiThreadId]: ThreadSummary }; layout?: CarrierLayout; backend?: keyof BackendNames; indexing?: true; listing?: true; updating?: true }

// ---- Pi entry shapes (docs/wire-boundary.md, design 4 and 5) ----
// The projection (src/pi/projection.ts) and the versioned index rows are their only constructors. They carry no
// model, usage, cost or other native field: billing stays in the hub.

/**
 * A tool call's arguments as the transcript shows them: one flat shape for every tool. `summary` is the call's one
 * line. The whole preview serializes within one bound (boundToolArgs); past it the summary and as many targets as
 * fit remain, `omitted` names every cut, and the block sets `argsClipped`.
 */
export type ToolArgsPreview = {
	summary: string;
	command?: string;
	path?: string;
	paths?: string[];
	edits?: { oldText: string; newText: string }[];
	content?: string;
	text?: string;
	/** What the bound cut: a count of dropped paths or edits, or `true` for a shortened or dropped field. */
	omitted?: ToolArgsOmitted;
};
export type ToolArgsOmitted = { summary?: true; path?: true; command?: true; paths?: number; edits?: number; content?: true; text?: true };
export type PiBlock =
	| { type: "text"; text: string }
	| { type: "thinking"; text: string; clipped?: boolean }
	| { type: "tool"; callId: string; name: string; args: ToolArgsPreview; argsClipped?: boolean }
	| { type: "image"; mimeType: string };
/** Who injected a message into the Session. `other` is any extension this list does not know. */
export type InjectedKind = "intercom" | "alert" | "direct-message" | "team-update" | "auto-compact" | "other";
/**
 * One message an extension injected into the Session, as its row shows it (rule 2): `label` is the kind badge,
 * `text` the first message's body. A delivery of several messages lists each in `parts`.
 */
export type InjectedMessage = { kind: InjectedKind; label: string; sender?: string; text: string; parts?: { from?: string; text: string }[] };
/** A card the preview shortened at its own bound; the card offers the source entry of `clippedBytes` UTF-8 bytes. */
export type PiClipped = { clipped?: boolean; clippedBytes?: number };
export type PiEntry = { bodyAvailable?: boolean } & (
	| { id: string; kind: "user"; ts?: number; text: string; images: number }
	| { id: string; kind: "assistant"; ts?: number; blocks: PiBlock[]; stop?: string; error?: string }
	| ({ id: string; kind: "tool-result"; ts?: number; callId: string; name: string; isError: boolean; text: string; truncated: boolean } & PiClipped)
	| ({ id: string; kind: "compaction"; summary: string; reason?: string; ts?: number } & PiClipped)
	| { id: string; kind: "reset"; handoff?: string; ts?: number }
	| { id: string; kind: "system"; changed: string[] }
	| ({ id: string; kind: "custom"; entryKind: string; ts?: number; message: InjectedMessage } & PiClipped)
);
/** One undelivered submission as the composer shows it. */
/** Each field of `T`, optional ones included: a projection typed with it fails to compile when it leaves a field out. */
export type Every<T> = { [K in keyof Required<T>]: T[K] | undefined };
/** One undelivered submission as the composer shows it. `images`: how many images it carried; Pi returns text only, so a returned message loses them. */
/** `stopped`: a relaunch stopped Pi before it sent the message (thread.relaunch); its text is here only. */
export interface PiQueuedItem { id: string; mode: string; content: string; state: ControlSubmission["state"] | "unknown" | "stopped"; truncated?: boolean; images?: number }
/** A Pi Session's thread topic. `live.run` is present while the Session runs a turn. */
export type PiThreadView = {
	/** Content key for bounded Pi pages and body reads. */
	sourceVersion?: string;
	conversationId: string;
	/** Entries before the window that this view does not carry. */
	hiddenBefore: boolean;
	entries: PiEntry[];
	live: { run?: { activity?: Activity } };
	inbox: { items?: PiQueuedItem[] };
	/** `model`: the Session's latest model, as the threads list shows it. */
	agent: { cwd?: string; asOf?: number | null; readError?: string | null; model?: string };
	usage: { costUsd?: number };
	/** The Session has no head of this build's derivation yet (ThreadSummary.updating): no entries, no usage. */
	updating?: true;
};

// ---- The hub → browser contract (docs/wire-boundary.md) ----
// One registry declares every op and topic a Pi Host, its views and the hub serve, with their arguments and values.
// PiHost, PiView and the web client are typed by it; the hub relays frames unchanged.

/** One op's arguments and result. */
export type OpSpec<A, R> = { args: A; result: R };
/** A result that carries nothing. */
export type Done = Record<string, never>;
/** No parameters or no ops: an empty object type that adds no keys to an intersection or mapped type. */
// `{}` is the empty set of keys here.
export type None = {};

/**
 * One input the Session control admitted into Pi's queue, as the control reports it (P7: admission is not delivery).
 * `returned`: it left the queue undelivered and Pi's editor draft holds it (abort, dequeue). `dropped`: it left
 * undelivered and the draft does not hold it. Delivered ones carry no text: the Session file has it.
 */
export type ControlSubmission = { submission: string; deliverAs: "steer" | "followUp"; state: "queued" | "delivered" | "returned" | "dropped"; at: number; entryId?: string; text?: string; truncated?: boolean; images?: number };
/**
 * An action's reply: how it was delivered, its evidence, the Session entry it made when the Host names one, the
 * queued submission it made, and, for abort, what became of each queued submission.
 */
/** What a relaunch would lose: the turn (`activity`), queued messages, editor text, and launch flags it does not repeat. */
export type RelaunchCheck = { activity: "idle" | "working" | "compacting" | "blocked"; queued: number; editorEmpty: boolean; dropped: string[]; control: boolean };
/**
 * A relaunch's reply. `started`: the new Pi's control answered (or Pi has none). `unknown`: the carrier started Pi, but AmPi
 * has no proof it runs. `returned`: queued submissions Pi never sent; `delivered`: ones the Session file shows.
 */
export type ThreadRelaunched =
	| { evidence: "checked"; check: RelaunchCheck }
	| {
		evidence: "started" | "unknown";
		pane: string;
		stopped: { pid: number; signal: string };
		returned: string[];
		delivered: string[];
		dropped?: string[];
		warning?: string;
		repeat?: boolean;
		/**
		 * Who ran the start: the carrier's own start, or AmPi typing it into the pane's shell. Older Host agents send
		 * `herdr`; relaunchResult reads it as `carrier`.
		 */
		startedBy?: "carrier" | "shell";
	};
export interface ActionAck { via?: string; evidence?: string; entryId?: string; submission?: string; submissions?: ControlSubmission[] }
/**
 * A Pi Session's slash commands, from its live control (packages/pi-hc-control README, Slash commands).
 * `supported: false`: a TUI-only built-in that runs only in the Pi pane.
 */
export type SlashCommand = { name: string; description?: string; argsHint?: string; source: "builtin" | "extension" | "prompt" | "skill"; supported: boolean };
export type SlashCommands = { commands: SlashCommand[]; models: { ref: string; name?: string }[]; model: string | null; thinkingLevels: string[]; thinking?: string };
/**
 * A slash command's outcome. `handled`: a typed call returned and no user entry exists. `started`/`queued`: a skill or
 * template became a message, as for submit. `dispatched`: Pi has the extension command; its result shows in the pane.
 * `effect` is advisory: the model card reads the Session file.
 */
export interface CommandAck {
	via?: string;
	disposition: "handled" | "started" | "queued" | "dispatched";
	notice?: string;
	/** `/thinking`: `thinking` is the level Pi applied after clamping, `requested` the level asked for. */
	effect?: { model?: string; thinking?: string; requested?: string; changed?: boolean; name?: string };
	evidence?: string;
	entryId?: string;
	submission?: string;
}
/** Where the carrier puts a new pane: beside a running Session's pane, or in a new group (a Rex session). */
export type Placement = { beside: string; direction?: "right" | "down" } | { workspace: "new"; label?: string };
/** What became of a create's first prompt: typed into the pane, or the reason it was not. */
export type SubmittedPrompt = { via?: string; evidence?: string; error?: { code: string; message: string } };
/**
 * `thread.create`'s reply per backend. A Pi Session always has a pane; another backend declares its own reply type
 * here by augmentation, so `ThreadCreated.pane` stays required for Pi.
 */
export interface ThreadCreatedReplies {
	pi: ThreadCreated;
}
export type ThreadCreatedReply = ThreadCreatedReplies[keyof ThreadCreatedReplies];
/** `pending`: Pi has not written the Session file yet; the thread is listed from the create. */
export interface ThreadCreated { threadId: string; pane: string; evidence?: string; submitted?: SubmittedPrompt; warning?: string; pending?: true }
export type ThreadResumed = { threadId: string; pane: string; evidence?: string; warning?: string };
/** Compact navigation over the whole current branch. Ordinals are zero-based among projectable entries (non-null ui) on that branch. */
export type ThreadOutline = { version: string; totalEntries: number; users: { id: string; ordinal: number; firstLine: string }[]; truncated: boolean };
/** What a page holds of a thread's outline: its version and its last prompt. */
export type OutlineKnown = { version: string; lastId: string; lastOrdinal: number };
/**
 * A `thread.outline` reply. With `base` it is a delta on the outline the page holds at version `base`: `users` holds only
 * the prompts after the held last prompt. Without `base` it is the full outline (an old Host, a reset, nothing held).
 */
export type ThreadOutlineReply = ThreadOutline & { base?: string };

export type HistoryPage = { entries: PiEntry[]; more: boolean; version?: string };
/**
 * A read pinned to a `version` (`thread.history`, `thread.entry`) refuses with one of two codes:
 * - `stale_version`: the Session moved past that version. The read can succeed again at the newer version.
 * - `not_found`: the entry is not on the Session's current branch.
 * A `thread.history` miss while the Host still indexes the Session refuses with `indexing` instead: the entry may be in
 * bytes not indexed yet, so the read can succeed at a later version. A Session without a head of this build's
 * derivation (an upgrade, ThreadSummary.updating) refuses every indexed read with `indexing` until its derive commits.
 */
export const STALE_VERSION = "stale_version";
export const NOT_FOUND = "not_found";
export const INDEXING = "indexing";
/** One page of an entry's projected text; `next` is the offset of the following page. */
export type EntryPage = { text: string; next: number; more: boolean; version: string };
export type FleetSearchResult = SearchResult & { hostStatus: HostState["status"] };
/**
 * `thread.find` before the Host has indexed the Session. The state is transient: the Host's next `thread` frame
 * that carries a `sourceVersion` announces the index, and the same request then succeeds.
 */
export type FindIndexing = { indexing: true };
export type FindReply = SearchResult | FindIndexing;
export type PromptList = { prompts: { name: string; description: string; body: string }[]; skills: { name: string; description: string; path: string }[] };

/** Ops a Pi Host serves itself (src/pi/host.ts). */
export type HostOps = {
	/**
	 * `asText: true` marks plain text that starts with `/` as the owner's choice to send it as a message (the composer's
	 * `//` escape or "Send as text"). The Host refuses an unmarked one with "Slash text goes as a message only with
	 * asText; send a command with thread.command."
	 */
	"thread.submit": OpSpec<{ threadId: string; content: string; whenBusy?: "steer" | "followUp"; requestId?: string; images?: { data: string; mimeType: string }[]; asText?: true }, ActionAck>;
	"thread.abort": OpSpec<{ threadId: string }, ActionAck>;
	"thread.withdraw": OpSpec<{ threadId: string; submissionId: string }, { withdrawn: boolean }>;
	"thread.commands": OpSpec<{ threadId: string }, SlashCommands>;
	/** `key` makes a retry return the first reply; `abort` lets /compact stop a running turn. */
	"thread.command": OpSpec<{ threadId: string; name: string; args?: string; key?: string; abort?: boolean; whenBusy?: "steer" | "followUp" }, CommandAck>;
	"thread.create": OpSpec<{ requestId: string; cwd: string; place: Placement; name?: string; prompt?: string }, ThreadCreatedReply>;
	"thread.resume": OpSpec<{ requestId: string; threadId: string; place: Placement; cwd?: string; name?: string }, ThreadResumed>;
	"thread.close": OpSpec<{ threadId: string; lastPane?: boolean }, ActionAck>;
	/**
	 * Stops Pi in its pane and starts it on the same Session file there (pi-backend.md section 5). `check` stops
	 * nothing and reports what a relaunch would lose. Without `force`, a busy Pi, a queue, or editor text refuses.
	 * A retry with the same `requestId` joins the run or reads its answer.
	 */
	"thread.relaunch": OpSpec<{ threadId: string; requestId: string; force?: boolean; check?: boolean }, ThreadRelaunched>;
	"sessions.search": OpSpec<{ query: string }, FleetSearchResult>;
	"thread.outline": OpSpec<{ threadId: string; known?: OutlineKnown }, ThreadOutlineReply>;
	/**
	 * `from` (an entry ID, the reader's place) centers the result's windows and the result echoes `anchored`; `tail`
	 * puts them at the branch's end. Without either they hold the first matches. A Session the Host has not indexed
	 * yet answers `FindIndexing`; a copy outside the retained scope refuses with `not_found`.
	 */
	"thread.find": OpSpec<{ threadId: string; query: string; from?: string; tail?: boolean }, FindReply>;
	"thread.history": OpSpec<{ threadId: string; limit?: number; before?: string; around?: string; version?: string }, HistoryPage>;
	"thread.entry": OpSpec<{ threadId: string; entry: string; offset?: number; version?: string }, EntryPage>;
	"prompts.list": OpSpec<{ cwd?: string }, PromptList>;
	"models.list": OpSpec<Done, ModelChoice[]>;
};

export type RarebitAskArgs = { threadId: string; sideId?: string; question?: string; model?: string; end?: boolean };
/** `{}` after `end`; otherwise the side conversation with its newest turn answered or failed. */
export type RarebitAskResult = { side: RarebitSide } | Done;

/**
 * Views a Pi Host serves (src/pi/views), keyed by view name: the topic's parameters, the published value, and the
 * ops, requested as `view.<name>.<op>`.
 */
export type ViewTopics = {
	rarebit: {
		/** `around` names a linked entry: the page holds its Rarebit item, and `before` in the value is the page's cursor. */
		params: { threadId: string; before?: string; around?: string };
		value: RarebitValue;
		ops: {
			ask: OpSpec<RarebitAskArgs, RarebitAskResult>;
			/** `cachedOnly` answers from the cache, or null, and never starts a model call. */
		};
	};
	team: { params: { threadId?: string }; value: TeamValue; ops: None };
	"cos.timeline": { params: None; value: TimelineValue; ops: { locate: OpSpec<{ threadId: string; at: number }, { entry?: string; ref: string }> } };
	arc: { params: { threadId: string }; value: ArcValue; ops: { build: OpSpec<{ threadId: string; rebuild?: boolean; requestId?: string }, import("./arc.ts").RequestOutcome>; dismiss: OpSpec<{ threadId: string; dropId: string; toPosition: number }, import("./arc.ts").DismissResult> } };
};
export type ViewName = keyof ViewTopics;
/** A topic of one view; the default is the union over every view. */
export type ViewTopic<N extends ViewName = ViewName> = { [K in N]: { kind: "view"; view: K; threadId?: string } & ViewTopics[K]["params"] }[N];
/** What a view's subscribers get when its value throws; the next change retries. */
export type ViewFailure = { error: { code: "view_failed"; message: string } };
export type ViewValue<N extends ViewName = ViewName> = { [K in N]: ViewTopics[K]["value"] | ViewFailure }[N];

type UnionToIntersection<U> = (U extends unknown ? (u: U) => void : never) extends (i: infer I) => void ? I : never;
type Flat<T> = { [K in keyof T]: T[K] };
/** Every view op under its request name, `view.<name>.<op>`. */
export type ViewOps = Flat<UnionToIntersection<{ [N in ViewName]: { [O in keyof ViewTopics[N]["ops"] & string as `view.${N}.${O}`]: ViewTopics[N]["ops"][O] } }[ViewName]>>;

/** Every op a Pi Host serves. */
export type Ops = Flat<HostOps & ViewOps>;
export type OpName = keyof Ops;
export type OpResult<K extends OpName = OpName> = { [P in K]: Ops[P]["result"] }[K];
/** One handler per op: what PiHost dispatches. A missing or extra op, or a wrong result, fails to compile. */
export type OpHandlers<K extends OpName = OpName> = { [P in K]: (args: Ops[P]["args"]) => Promise<Ops[P]["result"]> };
/** A request for one op, its name correlated with its arguments. */
export type OpRequest<K extends OpName = OpName> = { [P in K]: { op: P; args: Ops[P]["args"] } }[K];

/** Topic values a Pi Host publishes besides its views. */
export type PiTopicValues = { threads: ThreadsState; thread: PiThreadView; node: { backend: "pi"; host: string } };
export type PiTopicValue = PiTopicValues[keyof PiTopicValues] | ViewValue;

/**
 * Extension points for another line's backend, by interface augmentation (`declare module`). Main declares them empty,
 * so every type below reads as the Pi Host's alone. `ExtraTopics`: topics by kind. `ExtraTopicValues`: their values
 * by the same kind. `ExtraOps`: ops by name; an op the Pi Host also serves takes either backend's arguments.
 */
// Empty here: another line augments it.
export interface ExtraTopics {}
// Empty here: another line augments it.
export interface ExtraTopicValues {}
// Empty here: another line augments it.
export interface ExtraOps {}

/**
 * `T` as a type alias of its fields. An interface carries no index signature, so it does not fit chord's JSON types;
 * the same fields as a mapped type do. Use it where a protocol interface meets a JSON-typed API.
 */
export type Wire<T> = { [K in keyof T]: T[K] };

/** What the browser may request of a host: the Pi Host's ops and any extra backend's, merged by name. */
export type ClientOps = {
	[K in OpName | keyof ExtraOps]: K extends OpName
		? OpSpec<Ops[K]["args"] | (K extends keyof ExtraOps ? ExtraOps[K] extends OpSpec<infer A, unknown> ? A : never : never), Ops[K]["result"]>
		: K extends keyof ExtraOps ? ExtraOps[K] : never;
};
/** The value the browser gets for a topic. */
export type TopicValue<T extends Topic> = T extends { kind: "view"; view: infer N extends ViewName }
	? ViewValue<N>
	: T extends { kind: infer K extends keyof PiTopicValues } ? PiTopicValues[K]
	: T extends { kind: infer K extends keyof ExtraTopicValues } ? ExtraTopicValues[K]
	: never;

/** Ops the hub serves itself (src/hub/hub.ts), on its own `hub` channel. */
export type HubOps = {
	"hosts.remove": OpSpec<{ id: string }, Done>;
	"hosts.reconnect": OpSpec<{ id: string }, Done>;
	/**
	 * The owner's intent for one Session by threadId: pinned or not. The hub applies it idempotently: a repeated
	 * intent keeps membership, the place and the host. `host`, the pin's first host hint, goes in only when the pin is
	 * created, and a new pin needs one; `pins.hint` moves it later. `title` is saved so the pin still reads when the
	 * Session is gone; a repeated pin with a new title renames in place.
	 */
	"pins.set": OpSpec<{ threadId: string; pinned: boolean; host?: string; title?: string }, Done>;
	/**
	 * Moves an existing pin's host hint to the Host that now lists the Session. It never creates or removes a pin: only
	 * `pins.set`, an owner action, changes which Sessions are pinned. A hint for an unpinned Session does nothing.
	 */
	"pins.hint": OpSpec<{ host: string; threadId: string }, Done>;
};
/** The hub's broadcast of every host link's state, after any change. */
/**
 * `build`: this hub's build version; a page whose own differs shows the reload banner. `config`: the hub.json this hub read at start, for the Host setup prompt. `skipped`: hub.json rows this hub does not
 * serve, because they name a node of the frozen durable line (DURABLE_FROZEN).
 */
export type HostsFrame = { t: "hosts"; build: string; hosts: HostState[]; config?: string; skipped?: SkippedHost[] };
/** A hub.json Host row of a kind this hub does not serve (`local` or `ssh`, a node of the frozen durable line). */
export type SkippedHost = { id: string; label: string; kind: string };
/**
 * What happened to durable Hosts and threads, for the owner and for an Alpha user whose threads were not converted; the
 * window, the hub and `ampi doctor` say it in these words (D29).
 */
export const DURABLE_FROZEN = "This build does not run durable Hosts: the durable line is frozen (see the README). Converted threads appear as Pi Sessions under your Pi Host. To read unconverted threads, run release/durable v0.2.0-durable.9, the last durable release, which gets no fixes.";
/** The one action that clears a skipped durable Host notice; the Sidebar and `ampi doctor` add it after DURABLE_FROZEN. */
export const DURABLE_HOST_CLEAR = "When you no longer need them in release/durable, remove the durable Hosts from hub.json to clear this message.";
/** One pinned Session (src/hub/pins.ts): threadId is the key, `host` the Host that last listed it. */
export type Pin = { host: string; threadId: string; title: string };
/** The hub's pin list, sent on connect and to every browser after a change. */
export type PinsFrame = { t: "pins"; pins: Pin[] };
