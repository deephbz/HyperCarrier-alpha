// The ledger on a session's worker: one document in the session's own Durable store, three tools behind code mode, and
// the gate that keeps swarms from messaging each other. A write commits its rows together with the tasks that tell
// others about it, so a restart neither loses nor repeats a delivery. Three tasks: `Wake` places one message in one
// agent; `Watch` tells main once when a swarm has come to rest; `Clock` tells it at an interval while work is unfinished.
import { agentTool, type Context, contribute, type FacetHost, obj, type PiRoamPrincipal, type RegistryValue, until } from "@earendil-works/pi-roam/v1";
import { conversationId, conversationKey, inputDraft, type InputAuthor } from "@earendil-works/pi-roam/v1/harness";
import {
	type ConversationHandle, type ConversationId, defineDoc, defineExtension, defineSignal, defineTask, hook, LiveDoc, type ToolExecutionApi, ToolTask, type SubmissionId, type Tx,
} from "@earendil-works/pi-roam/v1/worker";
import { answered, defineTool, HarnessPlugins, type KnownSettings, type OpenHarness, SessionHarness, SessionSettings } from "@earendil-works/pi-roam/v1/worker/harness";
import { ampiPlugin } from "../plugin.ts";
import {
	CLIP, LONG, MESSAGE, ReadInput, ReadResult, type Refused, type RowView, type State, STATUS_MINUTES, StatusInput, StatusResult, WriteInput, WriteResult,
} from "./contract.ts";
import { finished, MAIN, type Member, type Party, plan, refuse, resolveSwarm, type Row, type Rows, rowsOf, swarmOf, view, waitsFor } from "./ledger.ts";

export const NAMESPACE = "hc__ampi__swarm";
const READ = agentTool("hc.ampi.swarm", "read");
const WRITE = agentTool("hc.ampi.swarm", "write");
const STATUS = agentTool("hc.ampi.swarm", "status");
const SEND = "pi__subagents__tools__send";
const ANSWER = "pi__subagents__tools__answer";

/** Every swarm's rows (one without rows is dropped), and what the clock of status messages needs. */
export const Ledger = defineDoc<{
	swarms: { [swarm: string]: Rows };
	/** Milliseconds between two status messages. */
	every: number;
	/** No status until main next writes. */
	paused: boolean;
	/** When main last got one. Which changes it was told is on each row (`untold`). */
	told: number;
	/** The last status left changes out: they follow once main has read it. */
	more?: true;
	/** The last status, to see whether main has read it. */
	last?: SubmissionId;
}>({
	kind: ampiPlugin.id("swarm-ledger"), version: 2, scope: "session",
	initial: () => ({ swarms: {}, every: STATUS_MINUTES * 60_000, paused: false, told: 0 }),
	// Version 1 took every change since `told` for untold.
	migrate: (value) => {
		const ledger = structuredClone(value) as { swarms: { [swarm: string]: Rows }; every: number; paused: boolean; told: number };
		for (const rows of Object.values(ledger.swarms)) for (const row of Object.values(rows))
			if (row.updatedAt >= ledger.told && row.updatedBy.name !== MAIN) row.untold = true;
		return ledger;
	},
	checkpointWhen: (_value, _ops, { deltasSinceBase }) => deltasSinceBase >= 64,
});

export const WAKE = ampiPlugin.id("swarm-wake");
export const CLOCK = ampiPlugin.id("swarm-clock");
export type WakeInput = { swarm: string; to: string; keys: string[]; from: Party };
type WatchInput = { swarm: string };
type ClockState = { phase: "tick"; round: number };
/** Ends the clock's sleep early: what it waits for changed. One key per sleep. */
const Rearm = defineSignal({ name: ampiPlugin.id("swarm-rearm"), version: 1, schema: obj({}) });
type Draft = { swarms: { [swarm: string]: Rows }; more?: true };
/** Between two parts of a status, and between two looks whether main has read the last one. */
const PART_MS = 10_000;
/** Between the two looks that must both find a swarm at rest. */
const SETTLE_MS = 500;
const TERMINAL = { status: "terminal", outcome: { status: "completed", result: null } } as const;
const ABORTED = { status: "terminal", outcome: { status: "aborted" } } as const;
/** What a task in progress can be in; neither task ever waits on another. */
const LIVE = ["pending", "running", "sleeping"] as const;

/** The live tasks of `kind`, read before the commit's first table write. */
export async function live(tx: Tx, kind: string) {
	const found = [];
	for (const status of LIVE) {
		let cursor: Parameters<Tx["scanTasks"]>[2];
		do {
			const page = await tx.scanTasks({ kind, status }, 50, cursor);
			found.push(...page.items);
			cursor = page.next;
		} while (cursor !== undefined);
	}
	return found;
}
const pending = async (tx: Tx, kind: string, swarm: string) =>
	(await live(tx, kind)).some(({ input }) => (input as WatchInput).swarm === swarm);

/** Whether an agent has a run under way, and else why its last one ended without an answer. */
async function runOf(tx: Tx, { conversation }: Party): Promise<{ working: boolean; failed?: string }> {
	const { run, runFailure } = await tx.doc(LiveDoc, conversationId(conversation as Parameters<typeof conversationId>[0]));
	if (run !== undefined || runFailure === undefined) return { working: run !== undefined };
	const { reason, detail } = runFailure;
	return { working: false, failed: reason === "aborted" ? "stopped" : short((detail ? `${reason}: ${detail}` : reason).replace(/\s+/g, " "), CLIP) };
}
/** The first agent of the swarm with a run under way. */
async function working(tx: Tx, members: readonly Member[]): Promise<ConversationId | undefined> {
	for (const member of members)
		if ((await runOf(tx, member)).working) return conversationId(member.conversation as Parameters<typeof conversationId>[0]);
	return undefined;
}

/** Whether the last thing that happened to main is a Stop. Only its next run ends this. */
const stoppedByPerson = async (tx: Tx, settings: KnownSettings) =>
	(await tx.doc(LiveDoc, conversationId(settings.main))).runFailure?.reason === "aborted";

/** The live subagents of the session, by swarm; all of them without one. */
export function membersOf(settings: KnownSettings, swarm?: string): Member[] {
	return [...settings.conversations].flatMap(([conversation, own]) =>
		own.name === undefined || own.archived === true || (swarm !== undefined && swarmOf(own.name) !== swarm)
			? []
			: [{ conversation, name: own.name, ledger: own.tools === undefined || own.tools === null || own.tools.includes(NAMESPACE) }]);
}

const LEDGER: InputAuthor = { kind: "plugin", plugin: ampiPlugin.name, name: "AmPi task ledger" };
/** Says `text` to an agent at once. One that is `stopped` gets it into its conversation, which starts no run: it reads it when it next runs. */
async function say(tx: Tx, to: ConversationHandle, stopped: boolean, author: InputAuthor, text: string, now: number): Promise<SubmissionId | undefined> {
	const draft = inputDraft(author, text, []);
	if (!stopped) return to.admit(tx, { ...draft, whenBusy: "steer" });
	await tx.appendEntry(to.id, { ...draft.entry, model: [{ role: "user", content: draft.content, timestamp: now }] });
	return undefined;
}
const party = ({ conversation, name }: Party, main = false): InputAuthor =>
	({ kind: "conversation", conversation: conversation as Extract<InputAuthor, { kind: "conversation" }>["conversation"], name, ...(main ? { main: true as const } : {}) });

/**
 * Whose turn a conversation's call is. A compaction asks an agent for one more turn on a copy of its conversation:
 * that copy is nobody the registry knows, but it speaks for the agent (`copy`).
 */
export async function speaker(
	session: RegistryValue<OpenHarness | undefined>, id: ConversationId, settings: KnownSettings, context: Context,
): Promise<{ key: ReturnType<typeof conversationKey>; copy: boolean }> {
	const key = conversationKey(id);
	if (key === settings.main || settings.conversations.has(key)) return { key, copy: false };
	const { durable } = (await until(session, (value) => value !== undefined, context))!;
	const record = await durable.commit((tx) => tx.conversation(id), context);
	const own = record?.owner?.conversationId;
	return own !== undefined && own === record?.parent?.conversationId ? { key: conversationKey(own), copy: true } : { key, copy: false };
}

export function installSwarmWorker(host: FacetHost<PiRoamPrincipal>): void {
	contribute(host, ampiPlugin.id("swarm"), (self) => {
		self.contribute(HarnessPlugins, [swarmExtension(self.registry(SessionSettings), self.registry(SessionHarness))]);
	});
}

/** The ledger's extension; `source`: the session's registry of agents, `session`: its open harness. */
export function swarmExtension(source: RegistryValue<SessionSettings | undefined | null>, session: RegistryValue<OpenHarness | undefined>) {
	const known = async (context: Context): Promise<KnownSettings | undefined> => {
		const settings = await until(source, (value) => value !== undefined, context);
		return settings?.known ? settings : undefined;
	};

	/** The whole team's state for main, or without a `headline` what the last one left out, with the time it is told; undefined if there is nothing to say. */
	async function statusFor(tx: Tx, settings: KnownSettings, headline: string | undefined, now: number): Promise<string | undefined> {
		const ledger = await tx.doc(Ledger);
		const members = await Promise.all(membersOf(settings).map(async (member) => ({
			...member, ...(await runOf(tx, member)),
		})));
		const status = statusText(headline, ledger, members);
		if (status === undefined) return undefined;
		ledger.told = now;
		if (status.more) ledger.more = true;
		else delete ledger.more;
		for (const { swarm, key } of status.shown) delete ledger.swarms[swarm][key].untold;
		return status.text;
	}

	const Wake = defineTask<WakeInput, { phase: "deliver" }, null>({
		name: WAKE, version: 1, initial: () => ({ phase: "deliver" }),
		phases: {
			deliver: async (task, runtime, context) => {
				const { swarm, to, keys, from } = task.input;
				const target = await runtime.conversation(conversationId(to as Parameters<typeof conversationId>[0]), context);
				await known(context);
				await runtime.commit(async (tx) => {
					// As it is in this commit: an archive since then must count.
					const settings = source.value;
					if (!settings?.known || target === undefined) return TERMINAL;
					const main = to === settings.main;
					// Archived since the write: nothing may start it again. The status shows the rows it leaves.
					if (!main && !membersOf(settings, swarm).some(({ conversation }) => conversation === to)) return TERMINAL;
					const rows = rowsOf((await tx.doc(Ledger)).swarms, swarm);
					const news = keys.map((key) => (Object.hasOwn(rows, key)
						? view(rows, key, to, LONG)
						: { key, removed: true as const }));
					await say(tx, target, main && await stoppedByPerson(tx, settings), party(from, from.conversation === settings.main), wakeText(swarm, news, main), runtime.now());
					return TERMINAL;
				}, context);
			},
		},
		abort: (_task, runtime, context) => runtime.commit(() => ABORTED, context),
	});

	// `round`: a phase must leave a changed checkpoint, so each look counts itself. `rest`: the last look found nobody
	// at work; a message between agents can be on its way in that moment, so only a second look in a row counts.
	const Watch = defineTask<WatchInput, { phase: "watch"; round: number; rest: boolean } | { phase: "told" }, null>({
		name: ampiPlugin.id("swarm-watch"), version: 1, initial: () => ({ phase: "watch", round: 0, rest: false }),
		phases: {
			watch: async (task, runtime, context) => {
				const { swarm } = task.input;
				const { round, rest } = task.state.checkpoint;
				const next = (resting: boolean) => ({ phase: "watch", round: round + 1, rest: resting }) as const;
				const settings = await known(context);
				if (settings === undefined) return runtime.commit(() => TERMINAL, context);
				const main = (await runtime.conversation(conversationId(settings.main), context))!;
				let busy: ConversationId | undefined;
				await runtime.commit(async (tx) => {
					busy = await working(tx, membersOf(settings, swarm));
					if (busy !== undefined) return undefined;
					const coming = await pending(tx, Wake.definition.name, swarm);
					if (coming || !rest) return { status: "sleeping", until: runtime.now() + SETTLE_MS, checkpoint: next(!coming) };
					const text = await statusFor(tx, settings, `No agent of ${swarm} is working any more.`, runtime.now());
					if (text !== undefined) {
						const sent = await say(tx, main, await stoppedByPerson(tx, settings), LEDGER, text, runtime.now());
						if (sent !== undefined) (await tx.doc(Ledger)).last = sent;
					}
					return { status: "running", checkpoint: { phase: "told" } };
				}, context);
				if (busy === undefined) return;
				await (await runtime.conversation(busy, context))?.waitForIdle(context);
				await runtime.commit(() => ({ status: "running", checkpoint: next(false) }), context);
			},
			// Once main knows the end of everything, the clock need not sleep on; what did not fit is its next job. A commit cannot both signal and admit.
			told: (_task, runtime, context) => runtime.commit(async (tx) => {
				const ledger = await tx.doc(Ledger);
				if (!owed(ledger) || ledger.more) await setClock(tx, true);
				return TERMINAL;
			}, context),
		},
		abort: (_task, runtime, context) => runtime.commit(() => ABORTED, context),
	});

	// One for the session, while main has work or news it was not told of.
	const Clock = defineTask<Record<string, never>, ClockState, null>({
		name: CLOCK, version: 1, initial: () => ({ phase: "tick", round: 0 }),
		phases: {
			tick: async (task, runtime, context) => {
				const { round } = task.state.checkpoint;
				const settings = await known(context);
				if (settings === undefined) return runtime.commit(() => TERMINAL, context);
				const id = conversationId(settings.main);
				const main = (await runtime.conversation(id, context))!;
				await runtime.commit(async (tx) => {
					const ledger = await tx.doc(Ledger);
					// Whoever wrote may have removed what was left.
					if (!everyRow(ledger).some(({ untold }) => untold)) delete ledger.more;
					if (!owed(ledger)) return TERMINAL;
					const sleep = (until?: number) => ({
						status: "sleeping" as const, ...(until === undefined ? {} : { until }), signals: [Rearm.key(String(round))],
						checkpoint: { phase: "tick" as const, round: round + 1 },
					});
					// A pause stops the reminders of open work, never the rest of a message.
					if (ledger.paused && !ledger.more) return sleep();
					const now = runtime.now();
					const every = ledger.more ? PART_MS : ledger.every;
					if (now < ledger.told + every) return sleep(ledger.told + every);
					// Main is at work and has not come to the last status yet: a second one says nothing new. A person stopped it:
					// it gets news, but nothing to get it going.
					const unread = ledger.last !== undefined && (await tx.submission(ledger.last))?.status === "queued" && (await tx.doc(LiveDoc, id)).run !== undefined;
					if (await stoppedByPerson(tx, settings)) return sleep(now + ledger.every);
					const text = unread ? undefined : await statusFor(tx, settings, ledger.more ? undefined : `Team status, every ${every / 60_000} minutes while rows are unfinished.`, now);
					if (text === undefined) return sleep(now + every);
					ledger.last = await say(tx, main, false, LEDGER, text, now);
					return ledger.paused && !ledger.more ? sleep() : sleep(now + (ledger.more ? PART_MS : ledger.every));
				}, context);
			},
		},
		abort: (_task, runtime, context) => runtime.commit(() => ABORTED, context),
	});

	/** Keeps the clock right after a change: started if it is owed, woken if it waits for something else. Before any table write. */
	async function setClock(tx: Tx, wake: boolean): Promise<boolean> {
		const [clock] = await live(tx, Clock.definition.name);
		if (clock !== undefined && wake)
			await tx.signal(clock.id, Rearm, String(((clock.state as { checkpoint?: ClockState }).checkpoint?.round ?? 0) - 1), {});
		return clock === undefined;
	}

	/** Who calls, from the session's registry and never from an argument. */
	async function caller(api: ToolExecutionApi, context: Context) {
		const settings = await known(context);
		if (settings === undefined) return undefined;
		const { key: conversation } = await speaker(session, api.conversationId, settings, context);
		if (conversation === settings.main) return { settings, main: true, me: { conversation, name: MAIN } };
		const own = settings.conversations.get(conversation);
		return own?.name === undefined || own.archived ? undefined : { settings, main: false, me: { conversation, name: own.name } };
	}
	const STRANGER = refuse("caller", "only the main agent and its live subagents use the task ledger");

	/** The one swarm a call is about; a subagent may name only its own. */
	function scope(who: NonNullable<Awaited<ReturnType<typeof caller>>>, given: string | undefined, swarms: Record<string, Rows>): string | Refused {
		const own = swarmOf(who.me.name);
		const exists = (id: string) => Object.hasOwn(swarms, id) || membersOf(who.settings, id).length > 0;
		const id = !who.main ? own : given === undefined ? undefined : resolveSwarm(given, exists);
		if (id === undefined) return refuse("swarm", "name the swarm");
		// The one name that is no key of a plain object: rows under it would reach every object of the process.
		if (id === "__proto__") return refuse("swarm", `${id} cannot have a task ledger; use an agent with another name`);
		if (who.main || given === undefined || given === own || `${given}/` === own) return id;
		return refuse("swarm", `you are in ${own} and see only its task ledger; ask main about others`);
	}

	async function read(input: ReadInput, api: ToolExecutionApi, context: Context): Promise<ReadResult> {
		const who = await caller(api, context);
		if (who === undefined) return STRANGER;
		return api.commit(async (tx): Promise<ReadResult> => {
			const { swarms } = await tx.doc(Ledger);
			let ids: string[];
			if (who.main && input.swarm === undefined)
				ids = [...new Set([...Object.keys(swarms), ...membersOf(who.settings).map(({ name }) => swarmOf(name))])].sort();
			else {
				const id = scope(who, input.swarm, swarms);
				if (typeof id !== "string") return id;
				ids = [id];
			}
			const wanted = input.keys && new Set(input.keys);
			return {
				status: "ok", you: who.me.name,
				swarms: await Promise.all(ids.map(async (swarm) => ({
					swarm,
					rows: Object.entries(rowsOf(swarms, swarm))
						.filter(([key]) => !wanted || wanted.has(key)).map(([key]) => view(swarms[swarm], key, who.me.conversation, wanted ? Infinity : CLIP)),
					members: await Promise.all(membersOf(who.settings, swarm).map(async (member) => ({
						name: member.name, ...(await runOf(tx, member)), ledger: member.ledger,
					}))),
				}))),
			};
		}, context);
	}

	async function write(input: WriteInput, api: ToolExecutionApi, context: Context): Promise<WriteResult> {
		const who = await caller(api, context);
		if (who === undefined) return STRANGER;
		const { settings, main, me } = who;
		const boss: Member = { conversation: settings.main, name: MAIN, ledger: true };
		return api.commit(async (tx): Promise<WriteResult> => {
			const ledger = await tx.doc(Ledger);
			const now = api.now();
			const id = scope(who, input.swarm, ledger.swarms);
			if (typeof id !== "string") return id;
			const members = [...membersOf(settings, id), boss];
			const old = rowsOf(ledger.swarms, id);
			const result = plan(old, input.rows, me, boss, members, now);
			if (result.status === "refused") return result;
			const { rows, tell, ready } = result;
			if (Object.keys(rows).length === 0) delete ledger.swarms[id];
			else {
				if (!Object.hasOwn(ledger.swarms, id)) ledger.swarms[id] = {};
				const stored = ledger.swarms[id];
				for (const { key } of input.rows)
					if (Object.hasOwn(rows, key)) stored[key] = rows[key];
					else delete stored[key];
			}
			const resumed = main && ledger.paused;
			if (resumed) ledger.paused = false;
			// Reads and the signal come before the first task: a table write closes them.
			const watch = (!main || [...tell.keys()].some((to) => to !== settings.main)) && !(await pending(tx, Watch.definition.name, id));
			const clock = (await setClock(tx, resumed || !owed(ledger))) && owed(ledger);
			// Main's first status comes a whole interval after the work began.
			if (clock) ledger.told = Math.max(ledger.told, now);
			const options = { ownership: { kind: "conversation" }, conversationId: conversationId(settings.main), background: true } as const;
			for (const [to, keys] of tell) await tx.createTask(Wake, { swarm: id, to, keys, from: me }, options);
			if (watch) await tx.createTask(Watch, { swarm: id }, options);
			if (clock) await tx.createTask(Clock, {}, options);
			return {
				status: "ok", swarm: id, ready,
				rows: input.rows.map(({ key }) => {
					if (!Object.hasOwn(rows, key)) return { key, version: null, owner: null, yours: false };
					const { version, owner, yours } = view(rows, key, me.conversation, 0);
					return { key, version, owner, yours };
				}),
				told: [...tell.keys()].map((to) => members.find(({ conversation }) => conversation === to)!.name),
			};
		}, context);
	}

	const status = ({ minutes }: StatusInput, api: ToolExecutionApi, context: Context): Promise<StatusResult> =>
		api.commit(async (tx): Promise<StatusResult> => {
			const ledger = await tx.doc(Ledger);
			ledger.paused = minutes === 0;
			if (minutes > 0) ledger.every = minutes * 60_000;
			await setClock(tx, true);
			return { status: "ok", minutes };
		}, context);

	return defineExtension({
		name: ampiPlugin.id("swarm"),
		namespace: {
			name: NAMESPACE,
			description: "Subagents can message each other only if names share a prefix: audit/api, audit/web. Task ledger for those that do: owners, dependencies and news of the changes that concern each. Choose names before you spawn; one without a slash works alone.",
			instructions: INSTRUCTIONS,
		},
		tasks: [Wake, Watch, Clock],
		tools: [
			defineTool({
				name: READ, replay: "safe",
				description: "Reads the task ledger: rows, and the swarm's members with whether each is working. A subagent sees its own swarm, main any or all. Long goals and notes are clipped unless keys names the row. Reading marks nothing.",
				parameters: ReadInput, structuredOutputSchema: ReadResult,
				execute: async (input, api, context) => answered(await read(input, api, context)),
			}),
			defineTool({
				name: WRITE,
				description: `Adds, changes or removes rows, all of them or none. Take a row that has no owner: { rows: [{ key, version, state: "doing" }] }; if another agent was first you get a refusal with the row as it is. A row that has an owner stays theirs: it is yours to do only if the answer says yours: true. Finish it: { key, version, state: "done", note: "<result>" }. State an order with needs: ["key"]. The agents a change concerns get it by themselves: a row's owner, once the rows it needs are done; whoever added a row, when it stops. Refusals come back as { status: "refused", code, reason }; only a write without version to a row that exists throws.`,
				parameters: WriteInput, structuredOutputSchema: WriteResult,
				execute: async (input, api, context) => {
					const result = await write(input, api, context);
					// A script that does not look at the answer would go on as if the row had changed.
					if (result.status === "refused" && result.row !== undefined && input.rows.find(({ key }) => key === result.row!.key)?.version === undefined)
						throw new Error(`Nothing was written: ${result.reason}. row: ${JSON.stringify(result.row)}`);
					return answered(result);
				},
			}),
			defineTool({
				name: STATUS, scope: "main",
				description: `Sets how often you get the whole team's status while rows are unfinished (at first every ${STATUS_MINUTES} minutes), also when your run has ended. Match it to the work: minutes for a quick job, hours for a long one, 0 while only a person can continue.`,
				parameters: StatusInput, structuredOutputSchema: StatusResult,
				execute: async (input, api, context) => answered(await status(input, api, context)),
			}),
		],
		hooks: [
			// Nested code-mode calls pass here too. The tool list filters tools, never hooks.
			hook(ToolTask, {
				beforeTool: async (call, api, context) => {
					if (call.name !== SEND && call.name !== ANSWER) return undefined;
					const settings = await known(context);
					if (settings === undefined) return undefined;
					const { key, copy } = await speaker(session, api.conversationId, settings, context);
					const own = settings.conversations.get(key);
					// Pi Roam takes an agent that it does not know for main, and would sign the message so.
					if (own?.name !== undefined && copy) return { block: "This turn writes a compaction. Send messages after it." };
					const other = call.name === SEND ? call.arguments.to : call.arguments.name;
					if (own?.name === undefined || typeof other !== "string" || (call.name === SEND && other === MAIN)) return undefined;
					if (swarmOf(other) === swarmOf(own.name)) return undefined;
					return { block: `${other} is not in your swarm (${swarmOf(own.name)}). Only agents whose names share a prefix (pair/web, pair/api) can message each other. Send it to main, which can pass it on.` };
				},
			}),
		],
	});
}

const INSTRUCTIONS = `Main decides how the work splits: one agent, a swarm that shares a prefix, or several of either side by side. The task ledger says who does what; the text an agent is spawned with gives it context, and messages (pi__subagents__tools__send, within a swarm and with main) carry what is not work: a warning, a clarification, a finding.
Rows can be written without an owner before their agents exist (swarm: "audit/"); a row with an owner needs that agent spawned. A subagent with a tools allowlist needs ${NAMESPACE} in it.
Do not poll. Main hears at once when a row is blocked or failed, once when a swarm comes to rest, and at an interval while rows are unfinished (${STATUS}).
States: open, doing, blocked, done, failed. Any member may change any row of its swarm. A row can be started before its needs are done; its waitsFor lists them.
The task ledger separates agents' rows, not their files: subagents share the folder they work in.`;

const short = (text: string, max: number) => (text.length > max ? `${text.slice(0, max)}…` : text);
/** The first of `lines` that fit into `max` characters together, each cut to a share of it; at least one. */
function fit(lines: readonly string[], max: number): string[] {
	const kept: string[] = [];
	let size = 0;
	for (const line of lines) {
		const text = short(line, max - 4_000);
		size += text.length + 1;
		if (size > max && kept.length > 0) break;
		kept.push(text);
	}
	return kept;
}

/** What an agent reads when rows that concern it changed. Rows are JSON: their text is another agent's, not an instruction of the ledger's. */
function wakeText(swarm: string, news: readonly ({ key: string; removed: true } | RowView)[], main: boolean): string {
	const mine = news.find((row) => "yours" in row && row.yours);
	const cut = news.filter((row) => "clipped" in row).map(({ key }) => key);
	const where = main ? `swarm: ${JSON.stringify(swarm)}, ` : "";
	const lines = fit(news.map((row) => JSON.stringify(row)), MESSAGE);
	return [
		`Task ledger ${swarm} changed for you.`,
		...lines,
		...(lines.length < news.length ? [`${news.length - lines.length} more changed rows did not fit. Read them: ${READ}({ ${where}keys: ${some(news.slice(lines.length).map(({ key }) => key))} }).`] : []),
		...(cut.length > 0 ? [`Whole text of a clipped row: ${READ}({ ${where}keys: [${JSON.stringify(cut[0])}] }).`] : []),
		...(main || mine === undefined || !("version" in mine) ? [] : [
			`Put results in the row: ${WRITE}({ rows: [{ key: ${JSON.stringify(mine.key)}, version: ${mine.version}, state: "done", note: "<result>" }] }). The task ledger does not pass on your final answer.`,
		]),
	].join("\n");
}

/** The first keys of a list, as an argument that can be used as it is. */
const some = (keys: readonly string[]) => JSON.stringify(keys.slice(0, 20));

const everyRow = (ledger: Draft) => Object.values(ledger.swarms).flatMap((rows) => Object.values(rows));
const unfinished = (ledger: Draft) => everyRow(ledger).some(({ state }) => !finished(state));
/** Whether main has unfinished work, or an end it was not told of. */
const owed = (ledger: Draft) => everyRow(ledger).some((row) => !finished(row.state) || row.untold);

/** Each agent of a team with how it is, those that are alike together. */
function agentsText(team: readonly { name: string; working: boolean; failed?: string }[]): string {
	const alike = new Map<string, string[]>();
	for (const { name, working, failed } of team) {
		const how = working ? "working" : failed === undefined ? "idle" : failed === "stopped" ? "stopped" : `failed (${failed})`;
		alike.set(how, [...(alike.get(how) ?? []), name]);
	}
	return [...alike].map(([how, names]) => `${names.join(", ")} ${how}`).join("; ") || "none";
}

/**
 * What changed since main was last told, then what is unfinished. Changes come first and take what room they need:
 * only a status brings a result to main. `shown`: the changes that fit; the others stay untold (`more`), and follow in
 * parts: statuses without a `headline`, which hold nothing but them.
 */
function statusText(headline: string | undefined, ledger: Draft, members: readonly (Member & { working: boolean; failed?: string })[]): { text: string; shown: { swarm: string; key: string }[]; more: boolean } | undefined {
	if (!owed(ledger)) return undefined;
	const counts: string[] = [], left: string[] = [];
	const news: { swarm: string; key: string; at: number }[] = [];
	for (const [swarm, rows] of Object.entries(ledger.swarms)) {
		const all = Object.entries(rows);
		const open = all.filter(([, { state }]) => !finished(state));
		const changed = all.filter(([, { untold }]) => untold);
		if (open.length === 0 && changed.length === 0) continue;
		const count = (state: State) => all.filter(([, row]) => row.state === state).length;
		const team = members.filter(({ name }) => swarmOf(name) === swarm);
		counts.push(`${swarm} ${(["open", "doing", "blocked", "done", "failed"] as const).flatMap((state) => (count(state) > 0 ? [`${count(state)} ${state}`] : [])).join(", ")}. Agents: ${agentsText(team)}.`);
		news.push(...changed.map(([key, { updatedAt }]) => ({ swarm, key, at: updatedAt })));
		if (open.length > 0) left.push(`Unfinished in ${swarm}:`, ...open.map(([key, row]) => {
			const waits = waitsFor(rows, row);
			const agent = team.find(({ conversation }) => conversation === row.owner?.conversation);
			// "doing" reads as if someone works on it.
			const how = agent === undefined ? "archived" : agent.working ? undefined : agent.failed === undefined ? "idle" : agent.failed === "stopped" ? "stopped" : "failed";
			const owner = row.owner === null ? "nobody" : `${row.owner.name}${row.owner.name === MAIN || how === undefined ? "" : ` (${how})`}`;
			return `- ${key} (version ${row.version}): ${row.state}, ${owner}${waits.length > 0 ? `, waits for ${waits.slice(0, 5).map((need) => `${need} (${rows[need].state})`).join(", ")}${waits.length > 5 ? ` and ${waits.length - 5} more` : ""}` : ""}`;
		}));
	}
	// The oldest first, so that none waits for ever behind newer ones.
	news.sort((a, b) => a.at - b.at);
	const part = headline === undefined;
	const heads = part ? [] : fit(counts, MESSAGE / 4);
	const lines = fit(news.map(({ swarm, key }) => {
		const row = ledger.swarms[swarm][key];
		const { version, state, owner, note, goal } = view(ledger.swarms[swarm], key, "", CLIP);
		// Main knows the goals it wrote.
		return JSON.stringify({ key, version, swarm, state, owner, note, ...(row.createdBy.name === MAIN ? {} : { goal }) });
	}), part ? MESSAGE : MESSAGE / 2);
	const rest = part ? [] : fit(left, MESSAGE - [...heads, ...lines].reduce((sum, line) => sum + line.length + 1, 0));
	const shown = news.slice(0, lines.length), later = news.slice(lines.length);
	const text = [
		headline ?? "Team status, continued.", ...heads,
		...(!part && counts.length > heads.length ? [`${counts.length - heads.length} more swarms are not shown.`] : []),
		...(lines.length > 0 ? ["Changed since the last status:", ...lines] : []),
		...(later.length > 0 ? [`${later.length} more changes did not fit. They follow once you have read this. To read some now: ${READ}({ swarm: ${JSON.stringify(later[0].swarm)}, keys: ${some(later.filter(({ swarm }) => swarm === later[0].swarm).map(({ key }) => key))} }).`] : []),
		...rest,
		...(!part && left.length > rest.length ? [`${left.length - rest.length} more lines of unfinished rows did not fit.`] : []),
		...(!part && unfinished(ledger)
			? [`If work has stopped, get it going again. An idle owner whose note says what it waits for is waiting, not stopped. If only a person can continue, ${STATUS}({ minutes: 0 }) stops these messages until you next write.`] : []),
	].join("\n");
	return { text, shown, more: later.length > 0 };
}
