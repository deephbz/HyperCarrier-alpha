// Collects the facts from what Pi Roam and the ledger already store, for the past too, and starts nothing. Reads use
// snapshots and scans only: a transaction's `doc()` would create a missing document. Separate reads may be moments
// apart; the grace period in verdict.ts is far longer, so that never makes a false problem.
import type { Context } from "@earendil-works/pi-roam/v1";
import { conversationId, conversationKey, type ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import {
	CompactionTask, type Conversation, type ConversationId, type EntryId, type EntryRecord, type Harness, InboxDoc, LiveDoc, type TaskId, UsageDoc,
} from "@earendil-works/pi-roam/v1/worker";
import { StopsDoc } from "@earendil-works/pi-roam/v1/worker/sessions";
import type { KnownSettings } from "@earendil-works/pi-roam/v1/worker/harness";
import { progress } from "../compact/display.ts";
import type { committedReads } from "../compact/worker.ts";
import type { Inspect } from "../continuity/authority.ts";
import { fits, leftModel } from "../continuity/compile.ts";
import { LIMIT, TOTAL } from "../retry/contract.ts";
import { Retries, waits } from "../retry/worker.ts";
import { finished, MAIN, swarmOf, waitsFor } from "../swarm/ledger.ts";
import { CLOCK, Ledger, live, membersOf } from "../swarm/worker.ts";
import {
	type Agent, type Ask, type Compaction, type CompactionReport, LIMITS, type Report, type RetryReport, type Row, type Summary, type TeamReport,
} from "./contract.ts";
import { judgeCompaction, judgeTeam, retryText, type Wait } from "./verdict.ts";

export type Source = {
	durable: Harness; settings: KnownSettings; inspect: Inspect; facts: ReturnType<typeof committedReads>; now: number;
	/** Whether the owner lets a failed main agent go on by itself. */
	retries: boolean;
	/** The subagent that asks sees itself and its own swarm. Left out: a person or main, who see all. */
	only?: { key: ConversationKey; name: string };
};
/** Pi Roam's own task that carries a message to a subagent; `waits` in its input: a script waits for the answer. */
const SEND_TASK = "pi.subagents.reporter";
type Attempt = {
	id: TaskId; owner?: TaskId; input: { reason: Compaction["why"] }; startedAt?: number; endedAt?: number;
	state: { status: string; outcome?: { status: string; result?: { submissionId?: number; entryId?: number }; error?: { detail?: { reason?: unknown } } } };
};

const text = (entry: EntryRecord | undefined, role: string) => (entry?.model ?? []).flatMap((message) => (message.role !== role ? []
	: typeof message.content === "string" ? [message.content] : message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])))).join("\n").trim();
/** Size of the request that an assistant entry answered. */
function requested(entries: readonly EntryRecord[]): number | undefined {
	for (const { model } of entries) for (const message of model ?? []) {
		if (message.role !== "assistant") continue;
		const { input, cacheRead, cacheWrite } = message.usage;
		if (input + cacheRead + cacheWrite > 0) return input + cacheRead + cacheWrite;
	}
	return undefined;
}
const near = async (log: Conversation, query: { minEntryId?: EntryId; maxEntryId?: EntryId; order: "ascending" | "descending" }, ctx: Context, count = 20) =>
	(await log.entries(query, count, undefined, ctx)).items;
const cut = (value: string, max: number) => (value.length > max ? `${value.slice(0, max)}…` : value);

async function placedAt({ durable }: Source, { state }: Attempt, ctx: Context) {
	const result = state.outcome?.result;
	if (result?.entryId !== undefined) return { result: "placed" as const, entry: result.entryId as EntryId };
	const written = await durable.commit((tx) => tx.submission(result!.submissionId as Parameters<typeof tx.submission>[0]), ctx);
	if (written?.status === "queued") return { result: "queued" as const };
	return written?.entry !== undefined && written.status !== "unanswered" ? { result: "placed" as const, entry: written.entry } : { result: "unused" as const };
}

async function described(source: Source, log: Conversation, attempt: Attempt, ctx: Context): Promise<Compaction> {
	const { durable } = source;
	const { id, owner, input, startedAt, endedAt, state: { status, outcome } } = attempt;
	const base = {
		id, why: input.reason, agentWaited: owner !== undefined, ...(startedAt !== undefined && { startedAt }), ...(endedAt !== undefined && { endedAt }),
	};
	if (status !== "terminal") return { ...base, result: "running", writer: "unknown" };
	if (outcome?.status !== "completed") {
		const reason = outcome?.error?.detail?.reason;
		return { ...base, writer: "unknown", result: outcome?.status === "aborted" ? "stopped" : "failed", ...(typeof reason === "string" && { reason }) };
	}
	const place = await placedAt(source, attempt, ctx);
	// A restart can leave several turns for one compaction. All of them were paid for.
	const turns = (await durable.commit((tx) => tx.scanConversations({ ownerTaskId: id }, 10), ctx)).items;
	const entry = place.entry === undefined ? undefined : (await log.entries({ minEntryId: place.entry, maxEntryId: place.entry }, 1, undefined, ctx)).items[0];
	const summary = text(entry, "user");
	let writer: Compaction["writer"] = "unknown";
	let input_ = 0, cached = 0, cost = 0;
	for (const turn of turns) {
		const own = await durable.conversation(turn.id, ctx);
		// A copy starts with the conversation's own entries; only what was written in it is the turn's answer.
		const said = own && text((await near(own, { order: "descending" }, ctx)).find((one) => one.conversationId === turn.id && text(one, "assistant")), "assistant");
		if (summary) writer = said && summary.includes(said) ? "model" : writer === "model" ? writer : "pi-roam";
		for (const usage of Object.values((await durable.snapshot(UsageDoc, turn.id, ctx))?.models ?? {})) {
			input_ += usage.input + usage.cacheRead + usage.cacheWrite;
			cached += usage.cacheRead;
			cost += usage.cost.total;
		}
	}
	// One step can leave many tool results between a summary and the answers around it.
	const [before, after] = place.entry === undefined ? [] : await Promise.all([
		near(log, { maxEntryId: (place.entry - 1) as EntryId, order: "descending" }, ctx, 200),
		near(log, { minEntryId: (place.entry + 1) as EntryId, order: "ascending" }, ctx, 200),
	]).then((sides) => sides.map(requested));
	return {
		...base, ...place, writer,
		...(before !== undefined && { before }), ...(after !== undefined && { after }),
		// What Pi Roam's own summarizer cost is only in the conversation's total, so then the cost is unknown.
		...(writer === "model" && input_ > 0 && { cost, cached: cached / input_ }),
	};
}

/** A person's view of a conversation: main, or a subagent of the session. */
function named({ settings, only }: Source, key: ConversationKey): string | undefined {
	if (only && only.key !== key) return undefined;
	return key === settings.main ? MAIN : settings.conversations.get(key)?.name;
}

async function compactions(source: Source, ask: Ask, ctx: Context): Promise<CompactionReport | undefined> {
	const { durable, settings, only, inspect, facts } = source;
	const key = ask.conversation ?? only?.key ?? settings.main;
	const name = named(source, key);
	const id = conversationId(key);
	const log = name === undefined ? undefined : await durable.conversation(id, ctx);
	if (name === undefined || log === undefined) return undefined;
	const found: Attempt[] = [];
	let nothingToDo = 0, seen = 0;
	/** The oldest attempt looked at, while there are older ones. */
	let older: number | undefined;
	scan: for (let cursor: Parameters<Parameters<Parameters<Harness["commit"]>[0]>[0]["scanTasks"]>[2]; ; ) {
		const page = await durable.commit((tx) => tx.scanTasks({ kind: CompactionTask.definition.name, conversationId: id, order: "descending" }, 100, cursor), ctx);
		for (const task of page.items as unknown as Attempt[]) {
			if (ask.before !== undefined && task.id >= ask.before) continue;
			if (found.length === LIMITS.history || seen === LIMITS.attempts) break scan;
			older = task.id;
			seen++;
			const { outcome } = task.state;
			// Completed without a result: there was nothing to cut, or a failure paused compaction.
			if (outcome?.status === "completed" && outcome.result?.submissionId === undefined && outcome.result?.entryId === undefined) nothingToDo++;
			else found.push(task);
		}
		cursor = page.next;
		if (cursor === undefined) { older = undefined; break; }
	}
	const [state, budget, newest] = await Promise.all([durable.snapshot(LiveDoc, id, ctx), inspect(key, ctx), log.entries({}, 1, undefined, ctx)]);
	const tail = newest.items[0]?.id;
	const context = tail === undefined ? undefined : await facts(id, tail, () => log.context(ctx, { at: tail }), ctx);
	const history: Compaction[] = [];
	for (const attempt of found) history.push(await described(source, log, attempt, ctx));
	const { status, policy } = budget;
	const { target, budget: own } = status;
	const window = target?.capacity;
	const fit = !own || !target || fits(target, own);
	// The budget follows the session to a new model a moment later. Until then it is neither in force nor wrong.
	const moving = !!own && !!target && leftModel(own, target) && fit;
	const failed = state?.compactionFailure;
	const cause = failed && (await durable.commit((tx) => tx.task(failed.taskId), ctx) as unknown as Attempt | undefined)?.state.outcome?.error?.detail?.reason;
	const { at: startsAt } = progress(undefined, { ...policy, ...(window && { window }) }, own && status.applied ? { trigger: own.trigger } : {});
	const fact = {
		conversation: key, name,
		now: {
			...(target && { model: target.model }), ...(context?.estimated !== undefined && { used: context.estimated }),
			...(policy.enabled !== undefined && { enabled: policy.enabled }), ...(startsAt !== undefined && policy.enabled && { startsAt }),
			...(window && policy.reserveTokens !== undefined && { limit: Math.max(0, window - policy.reserveTokens) }),
			...(own && {
				budget: { working: own.working, percent: own.percent, ...(target && !moving && { applied: status.applied }), from: status.inherited ? "server default" as const : "this conversation" as const },
			}),
		},
		history, nothingToDo, ...(older !== undefined && { before: older }),
	};
	return { ...fact, ...judgeCompaction({
		...fact, failure: failed && { ...(typeof cause === "string" && { reason: cause }) }, misfit: !fit,
	}) };
}

/** What the retry does about the failure that main rests on, if it does anything. */
export async function retrying({ durable, settings, now, retries }: Pick<Source, "durable" | "settings" | "now" | "retries">, ctx: Context): Promise<RetryReport | undefined> {
	const id = conversationId(settings.main);
	const [live, stops, state] = await Promise.all([durable.snapshot(LiveDoc, id, ctx), durable.snapshot(StopsDoc, id, ctx), durable.snapshot(Retries, id, ctx)]);
	if (!retries || !live || live.run || state?.failure === undefined || live.runFailure?.taskId !== state.failure || (stops?.count ?? 0) !== (state.stops ?? 0)) return undefined;
	const { tries, all, task } = state;
	// Only what a task will do is promised.
	const nextAt = task !== undefined && (await waits(durable, task, ctx)) ? state.nextAt : undefined;
	const fact = { tries, limit: Math.min(LIMIT, tries + TOTAL - all), ...(nextAt !== undefined && { nextAt }) };
	return { ...fact, state: nextAt === undefined ? "gave up" : "waiting", text: retryText({ ...fact, all }, now) };
}

export async function team(source: Pick<Source, "durable" | "settings" | "only" | "now"> & { retrying?: boolean }, ctx: Context): Promise<TeamReport> {
	const { durable, settings, only, now } = source;
	const mine = only && swarmOf(only.name);
	const ledger = await durable.snapshot(Ledger, ctx);
	const state = async (id: ConversationId) => {
		const [doc, inbox, log] = await Promise.all([durable.snapshot(LiveDoc, id, ctx), durable.snapshot(InboxDoc, id, ctx), durable.conversation(id, ctx)]);
		const entries = log ? await near(log, { order: "descending" }, ctx) : [];
		const lastAt = entries.flatMap(({ model }) => model ?? []).find(({ role }) => role !== "system")?.timestamp;
		const used = requested(entries);
		const failure = doc?.runFailure?.reason;
		return {
			run: doc?.run ? "working" as const : failure === undefined ? "idle" as const : failure === "aborted" ? "stopped" as const : "failed" as const,
			...(failure && !doc?.run && failure !== "aborted" && { reason: failure }), ...(lastAt !== undefined && { lastAt }), ...(used !== undefined && { used }),
			...(inbox?.items.length && { unread: inbox.items.length }),
		};
	};
	const members = membersOf(settings, mine);
	const main = await state(conversationId(settings.main));
	const agents: Agent[] = await Promise.all(members.map(async ({ conversation, name, ledger }) =>
		({ name, conversation: conversation as ConversationKey, swarm: swarmOf(name), ledger, ...(await state(conversationId(conversation as ConversationKey))) })));
	const gone = new Set<Row>();
	const rows = Object.entries(ledger?.swarms ?? {}).flatMap(([swarm, all]) => (mine !== undefined && swarm !== mine ? [] : Object.entries(all).map(([key, row]) => {
		const view: Row = {
			swarm, key, version: row.version, state: row.state, ...(row.owner && { owner: row.owner.name }), goal: cut(row.goal, LIMITS.text), note: cut(row.note, LIMITS.text),
			waitsFor: waitsFor(all, row), updatedAt: row.updatedAt, updatedBy: row.updatedBy.name,
		};
		if (row.owner && row.owner.name !== MAIN && !members.some(({ conversation }) => conversation === row.owner!.conversation)) gone.add(view);
		return view;
	})));
	const { clock, sends } = await durable.commit(async (tx) => ({ clock: (await live(tx, CLOCK)).length > 0, sends: await live(tx, SEND_TASK) }), ctx);
	const waits = (await Promise.all(sends.map(async ({ id, input, startedAt }): Promise<Wait[]> => {
		const { from, to, waits } = input as { from?: ConversationId; to?: ConversationId; waits?: object };
		// Nobody can wait for main, so main is in no circle.
		if (!waits || from === undefined || to === undefined || startedAt === undefined) return [];
		const [waiting, answering] = [from, to].map((one) => agents.find(({ conversation }) => conversation === conversationKey(one)));
		if (waiting?.run !== "working" || answering === undefined) return [];
		// Whatever the agent wrote after it came after the step that waited: that script is over, stopped for example.
		const log = await durable.conversation(from, ctx);
		const later = log === undefined ? [] : await near(log, { minEntryId: (id + 1) as unknown as EntryId, order: "ascending" }, ctx, 1);
		return later.length > 0 ? [] : [{ from: waiting.name, to: answering.name, since: startedAt }];
	}))).flat();
	const judged = judgeTeam({ at: now, main: main.run, mainLastAt: main.lastAt, agents, rows, gone, waits, paused: ledger?.paused ?? false, retrying: source.retrying ?? false });
	// Everyone counts in the judgement; only what is shown has a limit, and who sits idle is left out first.
	if (agents.length > LIMITS.agents) agents.sort((a, b) => Number(a.run === "idle") - Number(b.run === "idle"));
	// What needs attention first, then what is unfinished, then the newest.
	const rank = (row: Row) => (row.stuck ? 0 : row.state === "blocked" || row.state === "failed" ? 1 : finished(row.state) ? 3 : 2);
	rows.sort((a, b) => rank(a) - rank(b) || b.updatedAt - a.updatedAt);
	const leftOut = Math.max(0, rows.length - LIMITS.rows) + Math.max(0, members.length - LIMITS.agents);
	return {
		...judged, main: main.run, agents: agents.slice(0, LIMITS.agents), rows: rows.slice(0, LIMITS.rows), ...(leftOut > 0 && { leftOut }), problems: judged.problems.slice(0, LIMITS.rows),
		...(ledger && rows.length > 0 && !only && {
			status: { everyMinutes: ledger.every / 60_000, paused: ledger.paused, ...(clock && !ledger.paused && main.run !== "stopped" && { nextAt: ledger.told + ledger.every }) },
		}),
	};
}

export async function diagnose(source: Source, ask: Ask, ctx: Context): Promise<Report> {
	const retry = source.only ? undefined : await retrying(source, ctx);
	const [compaction, crew] = [await compactions(source, ask, ctx), await team({ ...source, retrying: retry?.state === "waiting" }, ctx)];
	return { status: "ok", at: source.now, main: source.settings.main, ...(retry && { retry }), ...(compaction && { compaction }), team: crew };
}

/** The summary that one compaction placed, without Pi Roam's frame around it. */
export async function summaryOf(source: Source, { conversation: key, id }: { conversation: ConversationKey; id: number }, ctx: Context): Promise<Summary> {
	const none = { status: "ok", clipped: false } as const;
	const log = named(source, key) === undefined ? undefined : await source.durable.conversation(conversationId(key), ctx);
	const task = await source.durable.commit((tx) => tx.task(id as TaskId), ctx) as unknown as (Attempt & { kind: string; conversationId: ConversationId }) | undefined;
	if (!log || task?.kind !== CompactionTask.definition.name || conversationKey(task.conversationId) !== key) return none;
	const result = task.state.outcome?.result;
	if (result?.entryId === undefined && result?.submissionId === undefined) return none;
	const { entry } = await placedAt(source, task, ctx);
	if (entry === undefined) return none;
	const whole = text((await log.entries({ minEntryId: entry, maxEntryId: entry }, 1, undefined, ctx)).items[0], "user");
	const inner = /<summary>\n?([\s\S]*?)\n?<\/summary>\s*$/.exec(whole)?.[1] ?? whole;
	return { status: "ok", text: inner.slice(0, LIMITS.summary), clipped: inner.length > LIMITS.summary };
}
