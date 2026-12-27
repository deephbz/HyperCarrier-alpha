// The desired properties in ../README.md, on random conversations and at every point where a process can die.
// The model is a reader that never forgets: each message and each summary carries a unique mark, and a summary stands
// for every mark its writer saw. Detects: a message that neither the context nor a summary covers, a conversation that
// waits for its compaction, a turn that does not continue the live request, traces of the turn in the conversation,
// and a compaction that never ends, after any order of messages, tools, failures, stops and crashes.
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/pi-roam/v1";
import type { TaskId } from "@earendil-works/pi-roam/v1/worker";
import { PROMPT } from "../prompt.ts";
import { type Call, type Log, open, type Pause, WINDOW } from "./support.ts";

const ASK = JSON.stringify(PROMPT).slice(1, 60);
type Outcome = "answer" | "tool" | "error" | "empty";
type Reply = { tool?: string; error?: string; text?: string; tokens?: number; wait?: Promise<void> };

/** What is true whatever happens to the process: it outlives a crash. */
class Reader {
	readonly said: string[] = [];
	readonly faults: string[] = [];
	readonly turns: Call[] = [];
	/** Sent while the conversation works; in `said` once answered. */
	readonly sent = new Set<string>();
	marks = 0;
	/** The next live reply. */
	next: { tool?: boolean; big?: boolean } = {};
	gate: PromiseWithResolvers<void> | undefined;
	readonly #covers = new Map<string, Set<string>>();
	#live: Call | undefined;
	readonly #outcomes: Outcome[];
	constructor(outcomes: Outcome[]) { this.#outcomes = [...outcomes]; }

	/** The reader as of a stored history: what was said and which tools ran in it. */
	at(log: Log) {
		const stored = JSON.stringify(log), reader = new Reader([]);
		reader.marks = this.marks;
		reader.said.push(...this.said.filter((mark) => stored.includes(mark)));
		for (const [summary, marks] of this.#covers) reader.#covers.set(summary, marks);
		return reader;
	}

	#seen(text: string) {
		const seen = new Set(text.match(/«m\d+»/g));
		for (const summary of text.match(/«s\d+»/g) ?? []) for (const mark of this.#covers.get(summary) ?? []) seen.add(mark);
		return seen;
	}
	answer = (call: Call): Reply => {
		const { messages } = call.context, text = JSON.stringify(messages), seen = this.#seen(text);
		if (call.kind === "live") {
			const lost = this.said.filter((mark) => !seen.has(mark));
			if (lost.length) this.faults.push(`the live request lost ${lost}`);
			this.#live = call;
			const { tool, big } = this.next;
			this.next = { big };
			return tool ? { tool: "look" } : { tokens: big ? WINDOW - 45_000 : 100 };
		}
		if (call.kind === "turn") {
			this.turns.push(call);
			if (text.includes("history ends before this call completed")) this.faults.push("a made-up result for a tool that still runs");
			const same = (a: object[], b: object[]) =>
				JSON.stringify(a, (key, value) => (key === "timestamp" ? 0 : value)) === JSON.stringify(b, (key, value) => (key === "timestamp" ? 0 : value));
			const head = (of: Call) => JSON.stringify(of.context.messages).match(/«s\d+»/)?.[0];
			const live = this.#live?.context.messages;
			// The live conversation may have moved on: whichever is shorter is the start of the other.
			const history = messages.slice(0, messages.findIndex((m) => JSON.stringify(m).includes(ASK)));
			const both = Math.min(history.length, live?.length ?? 0);
			if (live && head(this.#live!) === head(call) && !same(history.slice(0, both), live.slice(0, both)))
				this.faults.push("the turn does not continue the live request");
			if (this.#live && call.options?.sessionId !== this.#live.options?.sessionId) this.faults.push("another cache key");
		}
		const outcome = this.#outcomes.shift() ?? "answer";
		const wait = call.kind === "turn" ? this.gate?.promise : undefined;
		if (outcome === "error") return { error: "down", wait };
		if (outcome === "empty") return { text: " ", wait };
		if (outcome === "tool" && call.kind === "turn") return { tool: "look", wait };
		const mark = `«s${this.#covers.size}»`;
		this.#covers.set(mark, seen);
		return { text: mark, wait };
	};
}

type World = Awaited<ReturnType<typeof open>>;
async function compactions(c: World): Promise<TaskId[]> {
	return (await c.harness.inspect(ctx)).tasks.filter(({ record }) => record.kind === "pi.compaction").map(({ record }) => record.id);
}
/** Sends a message. It counts as said once answered: until then it may still wait for its place. */
async function send(c: World, reader: Reader, next: Reader["next"] = {}) {
	const mark = `«m${reader.marks++}»`;
	reader.sent.add(mark);
	reader.next = next;
	const settled = (await c.send(mark)).wait(ctx);
	settled.then(() => { if (reader.sent.delete(mark)) reader.said.push(mark); }, () => {});
	return { settled };
}
async function say(c: World, reader: Reader, next: Reader["next"] = {}) {
	assert.equal((await (await send(c, reader, next)).settled).status, "done");
}
async function crash(t: TestContext, c: World, reader: Reader, pause: Pause, log: Log = [...c.log]) {
	await c.harness.close(ctx);
	return open(t, reader.answer, { log, pause });
}
/** Nothing runs any more, nothing is lost, and the conversation holds no trace of the turns. */
async function check(c: World, reader: Reader) {
	reader.gate?.resolve();
	reader.gate = undefined;
	await c.settle();
	// Messages are answered in order: once this one is, so are those that a crash left waiting.
	await say(c, reader);
	for (const mark of reader.sent) reader.said.push(mark);
	reader.sent.clear();
	await c.settle();
	await say(c, reader);
	await c.settle();
	assert.deepEqual(reader.faults, []);
	assert.deepEqual((await c.harness.inspect(ctx)).tasks, []);
	const kept = JSON.stringify((await c.root.entries({}, 1000, undefined, ctx)).items);
	assert.ok(!kept.includes(ASK) && !kept.includes("thought turn"));
	assert.deepEqual([...new Set(kept.match(/«m\d+»/g))].sort(), [...reader.said].sort(), "the history keeps every message");
	assert.deepEqual(c.errors.filter((error) => !/gave no summary|down|empty|host stopped/i.test(error)), []);
}

type Step = { op: "say" | "send"; tool: boolean; big: boolean } | { op: "compact" | "hold" | "release" | "stop" | "crash" };
function dice(seed: number) {
	let state = seed;
	const random = (n: number) => (state = (state * 48271) % 2147483647) % n;
	random(2);
	return random;
}
/** The timing of `seed`: how many turns of the event loop each commit, reply and tool result waits. */
function timing(seed: number): Pause {
	const random = dice(seed);
	return async () => { for (let n = random(4) * random(4); n > 0; n--) await new Promise((r) => setImmediate(r)); };
}
/** One random history and what the summary writers do in it. The same seed gives the same one. */
function history(seed: number): [Step[], Outcome[]] {
	const random = dice(seed);
	const pick = <T>(from: readonly T[]) => from[random(from.length)]!;
	const list = <T>(from: number, to: number, make: () => T) => Array.from({ length: from + random(to - from + 1) }, make);
	return [
		list(3, 16, (): Step => random(9) < 6
			? { op: random(3) ? "say" : "send", tool: random(2) === 0, big: random(2) === 0 }
			: { op: pick(["compact", "compact", "hold", "hold", "release", "release", "stop", "crash"] as const) }),
		list(0, 8, () => pick(["answer", "answer", "answer", "answer", "answer", "tool", "error", "empty"] as const)),
	];
}
async function run(t: TestContext, steps: Step[], outcomes: Outcome[], pause: Pause) {
	const reader = new Reader(outcomes);
	let c = await open(t, reader.answer, { pause });
	for (const step of steps) {
		if (step.op === "say") await say(c, reader, step);
		else if (step.op === "send") await send(c, reader, step);
		else if (step.op === "compact") await c.root.compact(undefined, ctx);
		else if (step.op === "hold") reader.gate ??= Promise.withResolvers();
		else if (step.op === "release") { reader.gate?.resolve(); reader.gate = undefined; }
		else if (step.op === "stop") for (const id of await compactions(c)) { await c.harness.abortTask(id, ctx); await c.harness.waitForTask(id, ctx); }
		else c = await crash(t, c, reader, pause);
	}
	await check(c, reader);
	await c.harness.close(ctx);
	return reader.turns.length;
}

// HC_SEED=<n> repeats one history; HC_RUNS=<n> runs more of them.
test("no order of events loses a message, blocks the conversation or leaves a trace", { timeout: 110_000 }, async (t) => {
	/** Fails if `steps` break a property or do not end. */
	const attempt = async (seed: number, steps: Step[], outcomes: Outcome[]) => {
		const late = Promise.withResolvers<never>();
		const timer = setTimeout(() => late.reject(new Error("the history never ends")), 5_000);
		try { return await Promise.race([run(t, steps, outcomes, timing(seed)), late.promise]); } finally { clearTimeout(timer); }
	};
	const first = Number(process.env.HC_SEED ?? 1 + Math.floor(Math.random() * 1e9));
	const runs = Number(process.env.HC_RUNS ?? (process.env.HC_SEED ? 1 : 150));
	let turns = 0;
	for (let seed = first; seed < first + runs; seed++) {
		let [steps, outcomes] = history(seed);
		try { turns += await attempt(seed, steps, outcomes); } catch (error) {
			// Drop every step that the failure does not need.
			let cause = error;
			for (let at = steps.length - 1; at >= 0; at--) {
				const fewer = steps.toSpliced(at, 1);
				try { await attempt(seed, fewer, outcomes); } catch (smaller) { steps = fewer; cause = smaller; }
			}
			assert.fail(`HC_SEED=${seed} breaks a property: ${JSON.stringify([steps, outcomes])}\n${cause}`);
		}
	}
	if (runs >= 150) assert.ok(turns > 100, `the histories compact: ${turns} turns`);
});

for (const [arrive, late] of [["nothing arrives", []], ["two messages arrive", [{ tool: true }, {}]]] as const) test(`a process that dies at any stored step of a compaction while ${arrive} loses nothing`, { timeout: 110_000 }, async (t) => {
	const reader = new Reader(["tool", "answer"]);
	const c = await open(t, reader.answer);
	for (const next of [{}, { tool: true }, {}]) await say(c, reader, next);
	const start = c.log.length;
	// The turn calls a tool.
	reader.gate = Promise.withResolvers();
	await c.root.compact(undefined, ctx);
	for (const next of late) await say(c, reader, next);
	reader.gate.resolve();
	await c.settle();
	const { log } = c;
	assert.equal(reader.turns.length, 2);
	assert.ok(log.length - start > 10);
	await check(c, reader);

	let resumed = 0;
	for (let n = start; n <= log.length; n++)
		for (const stopped of [false, true]) {
			const after = reader.at(log.slice(0, n));
			const again = await open(t, after.answer, { log: log.slice(0, n) });
			if (stopped) for (const id of await compactions(again)) await again.harness.abortTask(id, ctx);
			await again.settle();
			// With new messages Pi Roam may choose a later cut, which needs a new turn.
			if (!late.length && JSON.stringify(log.slice(0, n)).includes("«s0»")) assert.equal(after.turns.length, 0, `step ${n}: the answer was stored, so nothing is paid again`);
			resumed += after.turns.length;
			await check(again, after);
			await again.harness.close(ctx);
		}
	assert.ok(resumed > 0, "some steps resume the turn");
});
