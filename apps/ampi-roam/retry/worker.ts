// The main agent goes on by itself after its run failed for a reason that passes. When a run ends so, one commit
// judges the failure and starts one task, `Retry`, which sleeps in the session's own store and then continues the
// conversation from its committed transcript. README.md states the properties and the reasons.
import { type Context, contribute, type FacetHost, type PiRoamPrincipal, type RegistryValue, reportError, until, type Watchable } from "@earendil-works/pi-roam/v1";
import { conversationId, type InputAuthor, inputAuthor, inputDraft } from "@earendil-works/pi-roam/v1/harness";
import {
	type AssistantMessage, type Conversation, type ConversationId, defineDoc, defineExtension, defineTask, type EntryId, type EntryRecord, GenerationTask, type Harness, hook, LiveDoc,
	type TaskId, type Tx,
} from "@earendil-works/pi-roam/v1/worker";
import { HarnessPlugins, type OpenHarness, SessionHarness, SessionSettings } from "@earendil-works/pi-roam/v1/worker/harness";
import { StopsDoc } from "@earendil-works/pi-roam/v1/worker/sessions";
import { ampiPlugin } from "../plugin.ts";
import { LIMIT, MINUTE, RetrySwitch, TOTAL, waitBefore } from "./contract.ts";
import { passes } from "./errors.ts";

/** The main conversation's last judged failure and the attempts of its episode. */
export const Retries = defineDoc<{
	/** The task of the run that failed, so each failure is judged once. */
	failure?: TaskId;
	/** The newest entry then. */
	since?: EntryId;
	/** Attempts made since main's last step that worked. */
	tries: number;
	/** Attempts made since main's last answer or a person's last message. */
	all: number;
	/** The task that will make the next attempt, and when, if the machine stays awake. None: it gave up. */
	task?: TaskId;
	nextAt?: number;
	/** How many Stops were seen, and the newest entry at the last one. It holds until an answer or a person's message. */
	stops?: number;
	stop?: EntryId;
}>({
	kind: ampiPlugin.id("retry"), version: 1, scope: "conversation", history: "latest", fork: "initial",
	initial: () => ({ tries: 0, all: 0 }), checkpointWhen: () => true,
});

/** A look that comes this much late means that the machine slept or the server was down. */
const LATE = MINUTE / 2;
/** A failure that nobody judged is older than this when AmPi is new here or was away for long. It stays as it is. */
const OLD = 60 * MINUTE;
const TERMINAL = { status: "terminal", outcome: { status: "completed", result: null } } as const;
const ABORTED = { status: "terminal", outcome: { status: "aborted" } } as const;
const AMPI: InputAuthor = { kind: "plugin", plugin: ampiPlugin.name, name: "AmPi retry" };

/** Notes a person's Stop at its place in the transcript, and drops the wait. Says whether there was one to note. */
async function stopped(tx: Tx, id: ConversationId): Promise<boolean> {
	const { count } = await tx.doc(StopsDoc, id);
	const kept = await tx.doc(Retries, id);
	if (count === (kept.stops ?? 0)) return false;
	kept.stops = count;
	kept.stop = (await tx.latestEntryId(id)) ?? (0 as EntryId);
	forget(kept);
	return true;
}
/** Not judged, so that the failure counts again if nothing else forbids it. */
function forget(kept: { failure?: TaskId; task?: TaskId; nextAt?: number }) {
	delete kept.failure;
	delete kept.task;
	delete kept.nextAt;
}

/** The newest entries first. */
async function* newest(log: Conversation, context: Context): AsyncGenerator<EntryRecord> {
	for (let cursor: Parameters<Conversation["entries"]>[2]; ; ) {
		const page = await log.entries({ order: "descending" }, 50, cursor, context);
		yield* page.items;
		if ((cursor = page.next) === undefined) return;
	}
}
/** The Voice Desk plugin (apps/voice-desk) writes down what the owner says. No other plugin speaks for a person. */
const VOICE = "hc.voice-desk";
function byPerson(entry: EntryRecord): boolean {
	const author = inputAuthor(entry);
	return author?.kind === "person" || (author?.kind === "plugin" && author.plugin === VOICE);
}
const step = ({ model }: EntryRecord) => model?.findLast((message) => message.role === "assistant" && message.stopReason !== "error" && message.stopReason !== "aborted") as AssistantMessage | undefined;
const callsOf = (message: AssistantMessage) => message.content.filter((part) => part.type === "toolCall");

/** What happened since the failure judged last and since the last Stop, whichever is older. */
async function lately(log: Conversation, { since, stop }: { since?: EntryId; stop?: EntryId }, context: Context) {
	const from = Math.min(since ?? Infinity, stop ?? Infinity);
	let last: EntryId | undefined, at: number | undefined, worked = false;
	for await (const entry of newest(log, context)) {
		last ??= entry.id;
		// A line between people has no time.
		at ??= entry.model?.at(-1)?.timestamp;
		if (entry.id > from) {
			const own = step(entry);
			// A person wrote or spoke, or a run ended with an answer.
			if ((own && callsOf(own).length === 0) || byPerson(entry)) return { last, at: at ?? 0, worked: worked || entry.id > (since ?? 0), settled: entry.id };
			worked ||= own !== undefined && entry.id > (since ?? 0);
		} else if (at !== undefined) break;
	}
	return { last, at: at ?? 0, worked, settled: undefined };
}

/**
 * The tools of the last step that may have run, where the transcript does not say so. Pi Roam's own result of a call
 * that was cut off says that it "may have partially run". Two do not: one cut off too often, and a call inside a script
 * that caught the error. And a call has no result at all if the result could not be stored.
 */
export async function unsaid(log: Conversation, context: Context): Promise<string[]> {
	const names = new Set<string>(), results = new Set<string>();
	for await (const entry of newest(log, context)) {
		const author = inputAuthor(entry);
		const own = step(entry);
		for (const { id, name } of own ? callsOf(own) : []) if (!results.has(id)) names.add(name);
		if (own || (author?.kind === "plugin" && author.name === AMPI.name)) break;
		for (const message of entry.model ?? []) {
			if (message.role !== "toolResult") continue;
			results.add(message.toolCallId);
			const said = message.content.map((part) => (part.type === "text" ? part.text : "")).join("");
			const { diagnostics = [] } = (entry.data ?? {}) as { diagnostics?: { code?: string }[] };
			if (diagnostics.some(({ code }) => code === "restart_limit")) names.add(message.toolName);
			const { calls } = (message.details ?? {}) as { calls?: { name: string; error?: string }[] };
			if (said.includes(CUT_OFF) || !Array.isArray(calls)) continue;
			for (const { name, error } of calls) if (error?.includes(CUT_OFF) || error?.includes("it is not run again")) names.add(name);
		}
	}
	return [...names];
}
const CUT_OFF = "may have partially run";
const checkFirst = (tools: readonly string[]) =>
	`The connection to the model provider had failed. Before that, these tool calls were cut off, and they may have partially run: ${tools.join(", ")}. Check what they did before you repeat any of them.`;

type Wait = { failure: TaskId; wait: number };
/** `left`: milliseconds awake still to wait. `at`: when this look was due; 0 before the first. */
type Waiting = { phase: "wait"; left: number; at: number };

/** Whether the task of a wait is still there to make the attempt. */
export const waits = async (durable: Pick<Harness, "getTask">, task: TaskId, context: Context) => ((await durable.getTask(task, context))?.state.status ?? "terminal") !== "terminal";

/**
 * The extension; `judge`, which looks at the failure that main rests on and starts the wait for it; and `follow`, which
 * calls it at each Stop. `source`: the session's registry of agents, `session`: its open harness, `on`: the owner's switch.
 */
export function retryPart(
	source: RegistryValue<SessionSettings | undefined | null>, session: RegistryValue<OpenHarness | undefined>, on: Watchable<boolean>, now = Date.now,
) {
	const mainOf = () => (source.value?.known && !source.value.ended ? conversationId(source.value.main) : undefined);

	// Looks once a minute instead of sleeping to the end: only so it sees how much of the time the machine was awake.
	const Retry = defineTask<Wait, Waiting, null>({
		name: ampiPlugin.id("retry"), version: 1, initial: ({ wait }) => ({ phase: "wait", left: wait, at: 0 }),
		phases: {
			wait: async (task, runtime, context) => {
				const { failure } = task.input;
				const { at, left } = task.state.checkpoint;
				const id = runtime.conversationId;
				const time = runtime.now();
				const again = (rest: number) => ({ status: "sleeping", until: time + MINUTE, checkpoint: { phase: "wait", left: rest, at: time + MINUTE } }) as const;
				// Just woken, the machine may have no network yet: a whole minute awake must follow.
				const rest = at === 0 ? left : time > at + LATE ? Math.max(left, MINUTE) : left - MINUTE;
				try {
					const wanted = await until(on, (value) => value !== undefined, context);
					const main = (await runtime.conversation(id, context))!;
					const check = rest <= 0 ? await unsaid((await session.value!.durable.conversation(id, context))!, context) : [];
					await runtime.commit(async (tx) => {
						const { run, runFailure } = await tx.doc(LiveDoc, id);
						const kept = await tx.doc(Retries, id);
						// A person stopped it, somebody was first, or another conversation is main now: nothing to do.
						if ((await stopped(tx, id)) || kept.failure !== failure || run !== undefined || runFailure?.taskId !== failure) return TERMINAL;
						const now = mainOf();
						if (now !== undefined && now !== id) return TERMINAL;
						if (!wanted) {
							forget(kept);
							return TERMINAL;
						}
						if (rest > 0 || now === undefined) {
							kept.nextAt = time + Math.max(rest, MINUTE);
							return again(Math.max(rest, MINUTE));
						}
						kept.tries++;
						kept.all++;
						delete kept.task;
						delete kept.nextAt;
						const requestId = `${ampiPlugin.id("retry")}:${failure}`;
						await main.admit(tx, check.length === 0 ? { type: "continue", requestId } : { ...inputDraft(AMPI, checkFirst(check), []), requestId });
						return TERMINAL;
					}, context);
				} catch (error) {
					context.abortSignal?.throwIfAborted();
					reportError("AmPi retry", error, context);
					await runtime.commit(() => again(Math.max(rest, MINUTE)), context);
				}
			},
		},
		abort: (_task, runtime, context) => runtime.commit(() => ABORTED, context),
	});

	async function judge(context: Context): Promise<void> {
		const durable = session.value?.durable;
		const id = mainOf();
		if (durable === undefined || id === undefined) return;
		const [live, stops, kept] = await Promise.all([durable.snapshot(LiveDoc, id, context), durable.snapshot(StopsDoc, id, context), durable.snapshot(Retries, id, context)]);
		if ((stops?.count ?? 0) !== (kept?.stops ?? 0)) return void (await durable.commit((tx) => stopped(tx, id), context));
		const failure = live?.runFailure;
		if (live?.run || !failure || !passes(failure) || !(await until(on, (value) => value !== undefined, context))) return;
		// Judged, and still true: it gave up, or the attempt was made or has its task.
		if (kept?.failure === failure.taskId && (kept.task === undefined || await waits(durable, kept.task, context))) return;
		const { last, at, worked, settled } = await lately((await durable.conversation(id, context))!, kept ?? {}, context);
		if (now() - at > OLD || (kept?.stop !== undefined && (settled === undefined || settled <= kept.stop))) return;
		await durable.commit(async (tx) => {
			const { run, runFailure } = await tx.doc(LiveDoc, id);
			const own = await tx.doc(Retries, id);
			if ((await stopped(tx, id)) || own.stop !== kept?.stop || run !== undefined || runFailure?.taskId !== failure.taskId) return;
			if (own.failure === failure.taskId && own.task !== kept?.task) return;
			if (worked && own.failure !== failure.taskId) own.tries = 0;
			if (settled !== undefined && settled > (own.since ?? 0)) own.all = 0;
			forget(own);
			own.failure = failure.taskId;
			if (last !== undefined) own.since = last;
			if (own.tries >= LIMIT || own.all >= TOTAL) return;
			const wait = waitBefore(own.tries);
			own.nextAt = now() + wait;
			own.task = await tx.createTask(Retry, { failure: failure.taskId, wait }, { ownership: { kind: "conversation" }, conversationId: id, background: true });
		}, context);
	}

	/** Notes each Stop as it comes, so that what follows can be told from what came before. */
	function follow(context: Context): () => void {
		const { detach } = session.value!.durable.observeCommits({
			advance: ({ changes }) => {
				if (!changes.some((change) => change.type === "document" && change.record.kind === StopsDoc.definition.kind)) return;
				// No call into the session from here: the commit that is being told must end first.
				queueMicrotask(() => void judge(context).catch((error) => { if (!session.value?.closing) reportError("AmPi retry", error, context); }));
			},
			end() {},
		});
		return detach;
	}

	const extension = defineExtension({
		name: ampiPlugin.id("retry"),
		tasks: [Retry],
		hooks: [hook(GenerationTask, {
			onRunEnd: async (end, api, context) => {
				if (end.kind === "unanswered" && api.conversationId === mainOf()) await judge(context);
			},
		})],
	});
	return { extension, judge, follow };
}

export function installRetryWorker(host: FacetHost<PiRoamPrincipal>): void {
	contribute(host, ampiPlugin.id("retry"), (self) => {
		const session = self.registry(SessionHarness);
		const on = self.get(RetrySwitch, {}).on;
		const settings = self.registry(SessionSettings);
		const { extension, judge, follow } = retryPart(settings, session, on);
		self.contribute(HarnessPlugins, [extension]);
		// A run may have failed while no code of this part ran, while the switch was off or before the settings were known.
		const look = async (context: Context) => {
			await (await until(session, (value) => value !== undefined, context))!.ready(context);
			await judge(context);
		};
		let live: Context | undefined, unfollow: (() => void) | undefined;
		const attach = () => {
			unfollow?.();
			unfollow = live && session.value && !session.value.closing ? follow(live) : undefined;
		};
		self.onLive(async (context) => {
			live = context;
			context.abortSignal?.addEventListener("abort", () => { live = undefined; attach(); }, { once: true });
			attach();
			await look(context);
		});
		self.on(session, attach);
		self.on(on, (_value, context) => look(context));
		self.on(settings, (_value, context) => look(context));
	});
}
