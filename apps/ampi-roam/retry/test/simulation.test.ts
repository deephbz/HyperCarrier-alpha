// The retry on Pi Roam's real scheduler with simulated time (../../swarm/test/world.ts). Detects: a session that stays
// stopped after the network is back, an attempt that a person's Stop forbade, two runs for one failure, a burst after
// the machine slept, an endless series, a retry that a crash loses or doubles, and work done again without a check.
import assert from "node:assert/strict";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as ctx, type Context } from "@earendil-works/pi-roam/v1";
import { conversationKey, inputDraft } from "@earendil-works/pi-roam/v1/harness";
import { LiveDoc, ROOT_CONVERSATION_ID as MAIN, type ToolRegistration } from "@earendil-works/pi-roam/v1/worker";
import type { OpenHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import { stopConversation } from "@earendil-works/pi-roam/v1/worker/sessions";
import { Machine, type Script, World } from "../../swarm/test/world.ts";
import { retrying } from "../../diagnostics/report.ts";
import { LIMIT, MINUTE, TOTAL } from "../contract.ts";
import { Retries, retryPart } from "../worker.ts";
import { LASTING } from "./failures.ts";

const HOUR = 60 * MINUTE;
/** A provider that answers or not, and when main asked it. One attempt is several requests, seconds apart. */
class Net {
	down = false;
	on = true;
	/** What the session's settings do when the part reads them. */
	settings: "there" | "missing" | "throw" = "there";
	/** When each run of main began to ask. */
	readonly runs: number[] = [];
	readonly shown: (readonly string[])[] = [];
	tools: ToolRegistration[] = [];
	play: Script = () => "ok";
	#last = -Infinity;
	#run: unknown;
	readonly script: Script = async (agent, last, world, said) => {
		if (agent !== "main") return this.down ? { fail: true } : "ok";
		const run = (await world.harness.snapshot(LiveDoc, MAIN, ctx))?.run?.inputs[0];
		if (run !== this.#run || world.machine.now - this.#last > MINUTE) this.runs.push(world.machine.now);
		this.#run = run;
		this.#last = world.machine.now;
		this.shown.push(said);
		return this.down ? { fail: true } : this.play(agent, last, world, said);
	};
	machine(): Machine {
		const machine = new Machine(this.script);
		machine.error = "Request timed out.";
		machine.part = (source, session) => {
			const on = { get value() { return net.on; }, watch: async () => ({ value: net.on, start() {}, stop: async () => ({ kind: "stopped" }), closed: new Promise(() => {}) }) };
			const net = this;
			const open = { get value() { const value = session.value; return value && { ...value, durable: value.durable }; }, watch: session.watch } as typeof session;
			const read = { get value() {
				if (net.settings === "throw") throw new Error("no settings");
				return net.settings === "missing" ? null : source.value;
			}, watch: source.watch } as typeof source;
			const { extension, judge, follow } = retryPart(read, open, on as never, () => machine.now);
			return { extension: { ...extension, tools: this.tools }, opened: async () => { follow(ctx); await judge(ctx); } };
		};
		return machine;
	}
	/** Minutes from `start` to each run since. */
	since(start: number) { return this.runs.filter((at) => at >= start).map((at) => Math.round((at - start) / MINUTE)); }
}
const retries = async (world: World) => (await world.harness.snapshot(Retries, MAIN, ctx)) ?? Retries.definition.initial();
const failed = async (world: World) => (await world.harness.snapshot(LiveDoc, MAIN, ctx))?.runFailure;
/** What Diagnostics says. */
const told = (world: World, on = true) => retrying({ durable: world.harness as never, settings: { main: conversationKey(MAIN) } as never, now: world.machine.now, retries: on }, ctx);
/** A person's Stop as Pi Roam makes it. */
const stop = async (world: World) => {
	const stopping = stopConversation({ durable: world.harness, ready: async () => {}, closing: false } as unknown as OpenHarness, conversationKey(MAIN), ctx);
	await world.still();
	await stopping;
};
const REPORT = { kind: "subagent", name: "audit/api", conversation: conversationKey(MAIN), outcome: "failed" };
/** What starts main and is no word of a person. */
const OTHERS = [
	REPORT, { kind: "plugin", plugin: "hc.cos", name: "Mailbox" }, { kind: "plugin", plugin: "hc.voice-desk.clock", name: "Pi Voice (the owner, by voice)" },
	{ kind: "agent", session: "00000000-0000-7000-8000-000000000001", name: "cos", conversation: conversationKey(MAIN) }, REPORT,
];
/** The owner's spoken message, as the Voice Desk plugin sends it. */
const VOICE = { kind: "plugin", plugin: "hc.voice-desk", name: "Pi Voice (the owner, by voice)" };
/** A subagent's report, or a message from somebody else, which starts main. */
const report = async (world: World, author: object = REPORT) => (await world.harness.conversation(MAIN, ctx))!.submit(
	{ ...inputDraft(author as never, "Failed: model_error. Request timed out.", []), onAbort: "keep" } as never, ctx);
/** A line between people, which main does not read. It has no time. */
const chat = async (world: World) => (await world.harness.conversation(MAIN, ctx))!.submit({ type: "write", entry: { kind: "pi.sessions.chat", data: { said: "x" } } } as never, ctx);
/** Main fails now, with nobody left to help it. */
async function broken(net = new Net()) {
	const world = await World.open(net.machine());
	net.down = true;
	const start = world.machine.now;
	await world.say("main", "work");
	await world.pass(30_000);
	assert.ok(await failed(world));
	return { net, world, start };
}
const sum = (list: number[]) => list.map((_, at) => list.slice(0, at + 1).reduce((a, b) => a + b, 0));

test("while the network is away: 2, 5, 15, then every 15 minutes, up to the limit and then never again", async () => {
	const { net, world, start } = await broken();
	assert.deepEqual([(await told(world))?.state, (await told(world))?.tries, await told(world, false)], ["waiting", 0, undefined]);
	await world.pass(24 * HOUR);
	assert.equal((await told(world))?.state, "gave up");
	const waits = [0, 2, 5, ...Array.from({ length: LIMIT - 2 }, () => 15)];
	// Each failed attempt itself takes some seconds, so the times drift by less than a third of a minute each.
	const seen = net.since(start);
	assert.equal(seen.length, 1 + LIMIT);
	for (const [at, due] of sum(waits).entries()) assert.ok(seen[at]! >= due && seen[at]! <= due + 1 + at / 3, `${at}: ${seen[at]} for ${due}`);
	assert.deepEqual([(await retries(world)).tries, (await retries(world)).nextAt], [LIMIT, undefined]);
	assert.deepEqual(world.errors, []);
	await world.close();
});

test("when it is back, main goes on without a word from anybody, and the next failure starts from the beginning", async () => {
	const { net, world, start } = await broken();
	await world.pass(10 * MINUTE);
	net.down = false;
	const before = (await world.heard("main")).length;
	await world.pass(3 * HOUR);
	assert.deepEqual(net.since(start), [0, 2, 8, 23]);
	assert.equal(await failed(world), undefined);
	assert.equal(await told(world), undefined);
	const { text, answered } = await world.shown("main");
	assert.ok(answered);
	assert.equal((await world.heard("main")).length, before, "nothing is said to main");
	assert.equal(text.split("agent:main work").length, 2, "the request stands there once");
	net.down = true;
	const again = world.machine.now;
	await world.say("main", "more");
	await world.pass(4 * MINUTE);
	assert.deepEqual(net.since(again), [0, 2]);
	await world.close();
});

test("progress inside a run ends the episode too; a message from an agent does not", async () => {
	const net = new Net();
	const { world } = await broken(net);
	await world.pass(30 * MINUTE);
	assert.equal((await retries(world)).tries, 3);
	const main = (await world.harness.conversation(MAIN, ctx))!;
	const from = (text: string) => main.submit(inputDraft({ kind: "plugin", plugin: "hc.ampi" as never, name: "AmPi task ledger" }, text, []), ctx);
	await from("Team status");
	await world.pass(MINUTE);
	assert.equal((await retries(world)).tries, 3, "still the same trouble");
	// One step succeeds, then the network is gone again.
	net.play = () => { net.down = true; return { tool: "read", input: {} }; };
	net.down = false;
	await world.pass(16 * MINUTE);
	assert.equal((await retries(world)).tries, 0);
	assert.ok(await failed(world));
	await world.close();
});

test("time asleep does not count: no burst, and no attempt in the first minute awake", async () => {
	const { net, world } = await broken();
	await world.pass(30_000);
	for (let nap = 0; nap < 20; nap++) {
		world.machine.now += HOUR;
		const woke = world.machine.now;
		// macOS wakes a sleeping Mac for some seconds now and then.
		await world.pass(nap === 19 ? 5 * MINUTE : 40_000);
		const seen = net.since(woke);
		if (nap < 19) assert.deepEqual(seen, [], `nap ${nap}`);
		else { assert.equal(seen.length, 1); assert.ok(net.runs.at(-1)! - woke >= MINUTE); }
	}
	await world.close();
});

test("a person's Stop ends it: while it waits, while it tries, and just before the failure", async () => {
	const waiting = await broken();
	await waiting.world.pass(MINUTE);
	await stop(waiting.world);
	assert.equal(await told(waiting.world), undefined);
	await waiting.world.pass(6 * HOUR);
	assert.equal(waiting.net.since(waiting.start).length, 1);
	await waiting.world.close();

	const trying = await broken();
	while (trying.net.since(trying.start).length < 2) await trying.world.pass(1_000);
	await stop(trying.world);
	await trying.world.pass(6 * HOUR);
	assert.equal(trying.net.since(trying.start).length, 2);
	await trying.world.close();

	// The Stop is noted, and the run fails before Durable's abort reaches it.
	const net = new Net();
	const world = await World.open(net.machine());
	net.down = true;
	const start = world.machine.now;
	await world.say("main", "work");
	const abort = Promise.withResolvers<void>();
	const late = new Proxy(world.harness, { get: (target, name) => {
		if (name === "conversation") return async (...args: Parameters<typeof target.conversation>) => { await abort.promise; return target.conversation(...args); };
		const value = Reflect.get(target, name, target);
		return typeof value === "function" ? value.bind(target) : value;
	} });
	const stopping = stopConversation({ durable: late, ready: async () => {}, closing: false } as unknown as OpenHarness, conversationKey(MAIN), ctx);
	await world.pass(30_000);
	assert.equal((await failed(world))?.reason, "model_error");
	abort.resolve();
	await world.still();
	await stopping;
	await world.pass(6 * HOUR);
	assert.equal(net.since(start).length, 1);
	assert.equal((await retries(world)).nextAt, undefined);
	await world.close();
});

test("a Stop holds for the run it stopped: the next one is helped again", async () => {
	const { net, world } = await broken();
	await stop(world);
	const again = world.machine.now;
	await world.say("main", "again");
	await world.pass(4 * MINUTE);
	assert.deepEqual(net.since(again), [0, 2]);
	await world.close();
});

test("a Stop holds past reports, other messages and restarts, until a person writes or speaks or a run ends with an answer", async () => {
	for (const release of ["person", "voice", "answer"] as const) for (const when of ["waiting", "working"] as const) {
		const net = new Net();
		let world: World;
		if (when === "waiting") ({ world } = await broken(net));
		else { world = await World.open(net.machine()); net.down = true; await world.say("main", "work"); }
		await stop(world);
		world = await world.crash();
		await chat(world);
		// Each message starts a run of its own, and one of them even gets a step done before it fails.
		for (const [at, author] of OTHERS.entries()) {
			net.play = () => { net.down = true; return { tool: "read", input: {} }; };
			net.down = at !== 2;
			const start = world.machine.now;
			await report(world, author);
			await world.pass(HOUR);
			assert.equal(net.since(start).length, 1, `${when}, message ${at}`);
			assert.equal(await told(world), undefined);
		}
		net.play = () => "ok";
		if (release === "answer") { net.down = false; await report(world); await world.pass(MINUTE); net.down = true; }
		const start = world.machine.now;
		if (release === "person") await world.say("main", "again"); else await report(world, release === "voice" ? VOICE : REPORT);
		await world.pass(4 * MINUTE);
		assert.deepEqual(net.since(start), [0, 2], `${when}, ${release}`);
		await world.close();
	}
});

test("a person who writes in the same moment as the Stop: a run that the Stop did not end is helped", async () => {
	for (const when of ["waiting", "working"] as const) {
		const helped: number[] = [];
		for (const gap of [0, 1, 3, 8, 21, 55, 200, 400]) {
			const net = new Net();
			let world: World;
			if (when === "waiting") ({ world } = await broken(net));
			else { world = await World.open(net.machine()); net.down = true; await world.say("main", "work"); }
			const stopping = stopConversation({ durable: world.harness, ready: async () => {}, closing: false } as unknown as OpenHarness, conversationKey(MAIN), ctx);
			for (let turn = 0; turn < gap; turn++) await Promise.resolve();
			const said = world.say("main", "go");
			await world.still();
			await Promise.all([stopping, said]);
			await world.pass(30_000);
			const failure = await failed(world);
			assert.equal((await retries(world)).nextAt !== undefined, failure?.reason === "model_error", `${when}, ${gap} turns: ${failure?.reason}`);
			if (failure?.reason === "model_error") helped.push(gap);
			assert.deepEqual(world.errors, []);
			await world.close();
		}
		assert.ok(helped.length > 0, when);
	}
});

test("after the last attempt, restarts and the switch start nothing", async () => {
	const { net, world: first } = await broken();
	let world = first;
	while ((await retries(world)).nextAt !== undefined || (await retries(world)).tries < LIMIT) await world.pass(MINUTE);
	await world.pass(MINUTE);
	const runs = net.runs.length;
	// Within the hour, in which a failure still counts as new.
	for (const on of [true, false, true, true]) {
		net.on = on;
		world = await world.crash();
		await world.pass(8 * MINUTE);
	}
	assert.equal(net.runs.length, runs);
	assert.equal((await told(world))?.state, "gave up");
	await world.close();
});

test("an error in the middle of an outage that waiting does not repair ends the series", async () => {
	const { net, world, start } = await broken();
	world.machine.error = "Connection error.: unable to verify the first certificate (UNABLE_TO_VERIFY_LEAF_SIGNATURE)";
	await world.pass(4 * MINUTE);
	world.machine.error = "Request timed out.";
	net.down = false;
	await world.pass(24 * HOUR);
	assert.deepEqual(net.since(start), [0, 2]);
	assert.equal(await told(world), undefined);
	await world.close();
});

test("a report, a message or a Stop in the very moment of the attempt: one run, and none after the Stop", async () => {
	for (const what of ["report", "person", "stop"]) for (const offset of [-1_000, -50, -3, -2, -1, 0, 1, 2, 3, 10, 50, 200, 1_000]) {
		const { net, world } = await broken();
		net.down = false;
		await world.pass((await retries(world)).nextAt! + offset - world.machine.now);
		const at = world.machine.now;
		const job = what === "report" ? report(world) : what === "person" ? world.say("main", "hey") : stop(world);
		await world.pass(40_000);
		await job;
		await world.pass(HOUR);
		const label = `${what} at ${offset}`;
		assert.equal(new Set(JSON.stringify(world.machine.log).match(/"requestId":"hc\.ampi\.retry:\d+"/g)).size <= 1, true, label);
		assert.equal(net.runs.filter((run) => run > at + 40_000).length, 0, label);
		if (what !== "stop") assert.equal(await failed(world), undefined, label);
		assert.deepEqual(world.errors, []);
		await world.close();
	}
});

test("a provider that gives one step and fails, again and again: the waits stay short, and all of it ends, restarts or not", async () => {
	const { net, world: first } = await broken();
	let world = first;
	const requests = net.shown.length;
	net.play = () => { net.down = true; return { tool: "read", input: {} }; };
	for (let due; (due = (await retries(world)).nextAt) !== undefined;) {
		assert.ok(due - world.machine.now <= 2 * MINUTE);
		net.down = false;
		await world.pass(due - world.machine.now + MINUTE / 2);
		world = await world.crash();
	}
	net.down = false;
	await world.pass(24 * HOUR);
	assert.equal(net.runs.length, 1 + TOTAL);
	// The worst case that README.md states: one request that works and four that fail, each time.
	assert.equal(net.shown.length - requests, 5 * TOTAL);
	const said = await told(world);
	assert.equal(said?.state, "gave up");
	assert.match(said!.text, /after 40 attempts/);
	// A report does not start it again. A person does.
	net.down = true;
	await report(world);
	await world.pass(HOUR);
	assert.equal(net.runs.length, 2 + TOTAL);
	await world.say("main", "again");
	await world.pass(4 * MINUTE);
	assert.equal(net.runs.length, 4 + TOTAL);
	await world.close();
});

test("a look that throws or finds no settings looks again; a wait that lost its task is started anew", async () => {
	for (const trouble of ["missing", "throw"] as const) {
		const { net, world, start } = await broken();
		net.settings = trouble;
		await world.pass(3 * MINUTE);
		assert.equal(net.since(start).length, 1);
		net.settings = "there";
		net.down = false;
		await world.pass(4 * MINUTE);
		assert.equal(net.since(start).length, 2, trouble);
		assert.equal(await failed(world), undefined);
		assert.deepEqual(world.errors, []);
		await world.close();
	}
	const { net, world, start } = await broken();
	await world.harness.abortTask((await retries(world)).task!, ctx);
	await world.pass(1_000);
	assert.equal((await told(world))?.state, "gave up", "nothing is promised that no task will do");
	await world.pass(HOUR);
	assert.equal(net.since(start).length, 1);
	const next = await (async () => { world.machine.now -= HOUR - MINUTE; return world.crash(); })();
	assert.equal((await told(next))?.state, "waiting");
	net.down = false;
	await next.pass(4 * MINUTE);
	assert.equal(await failed(next), undefined);
	await next.close();
});

test("whoever starts a run first replaces the attempt, and each failure gets at most one", async () => {
	for (const at of [30_000, 90_000, 2 * MINUTE - 500, 2 * MINUTE]) {
		const { net, world, start } = await broken();
		await world.pass(at - 30_000);
		net.down = false;
		await world.say("main", "are you there");
		await world.pass(3 * HOUR);
		const count = net.since(start).length;
		assert.ok(count === 2 || (at === 2 * MINUTE && count <= 3), `${at}: ${count}`);
		await world.close();
	}
	// The person's message fails as well: its own wait counts, the old one does not fire into it.
	const { net, world, start } = await broken();
	await world.pass(MINUTE);
	await world.say("main", "are you there");
	await world.pass(5 * MINUTE);
	assert.deepEqual(net.since(start), [0, 2, 4]);
	await world.close();
});

test("an error that waiting does not repair is left alone", async () => {
	for (const error of LASTING.filter(Boolean)) {
		const net = new Net();
		const machine = net.machine();
		const world = await World.open(machine);
		machine.error = error;
		net.down = true;
		await world.say("main", "work");
		await world.pass(MINUTE);
		const count = net.runs.length;
		assert.ok(await failed(world), error);
		await world.pass(HOUR);
		assert.equal(net.runs.length, count, error);
		await world.close();
	}
});

test("off means off, also for one that waits; on again helps the failure that is still there", async () => {
	const { net, world, start } = await broken();
	net.on = false;
	await world.pass(30 * MINUTE);
	assert.equal(net.since(start).length, 1);
	net.on = true;
	net.down = false;
	const next = await world.crash();
	await next.pass(3 * MINUTE);
	assert.equal(net.since(start).length, 2);
	assert.equal(await failed(next), undefined);
	await next.close();
});

test("a failure from before this part existed starts nothing if it is old", async () => {
	for (const [age, runs] of [[10 * MINUTE, 1], [3 * HOUR, 0]] as const) {
		const net = new Net();
		net.on = false;
		const { world } = await broken(net);
		net.on = true;
		net.down = false;
		world.machine.now += age;
		const start = world.machine.now;
		const next = await world.crash();
		await next.pass(HOUR);
		assert.equal(net.since(start).length, runs);
		await next.close();
	}
});

test("a line between people at the end, which has no time, does not make a failure old", async () => {
	const net = new Net();
	net.on = false;
	const { world } = await broken(net);
	await chat(world);
	net.on = true;
	net.down = false;
	const start = world.machine.now;
	const next = await world.crash();
	await next.pass(HOUR);
	assert.equal(net.since(start).length, 1);
	await next.close();
});

test("after a crash at any stored moment there is one attempt for each failure, none lost and none twice", { timeout: 110_000 }, async () => {
	const { net, world } = await broken();
	await world.pass(4 * MINUTE);
	const { log } = world.machine;
	const machine = world.machine;
	const from = log.findIndex((batch) => JSON.stringify(batch).includes("agent:main work"));
	assert.ok(from > 0 && log.length - from > 10);
	const total = log.length;
	const whole = machine.at(total);
	await world.close();
	for (let commits = from + 1; commits <= total; commits++) {
		const past = whole.at(commits);
		net.down = true;
		const open = await World.open(past);
		net.runs.length = 0;
		await open.pass(8 * MINUTE);
		net.down = false;
		await open.pass(20 * MINUTE);
		assert.equal(await failed(open), undefined, `goes on after commit ${commits}`);
		const stored = JSON.stringify(past.log);
		const ids = [...stored.matchAll(/"requestId":"hc\.ampi\.retry:(\d+)"/g)].map(([, id]) => id);
		assert.ok(ids.length > 0);
		assert.deepEqual(open.errors, [], `commit ${commits}`);
		const apart = net.runs.map((at, one, all) => (one === 0 ? Infinity : at - all[one - 1]!));
		assert.ok(apart.every((ms) => ms > 1.5 * MINUTE), `commit ${commits}: runs ${apart}`);
		const { answered, text } = await open.shown("main");
		assert.ok(answered);
		assert.equal(text.split("agent:main work").length, 2);
		await open.close();
	}
});

/** Main's step runs `tool`, the process dies in it `times` times, and then the network is away for a while. */
async function cutOff(tool: ToolRegistration, times: number) {
	const net = new Net();
	net.tools = [tool];
	let called = false;
	net.play = () => { if (called) return "ok"; called = net.down = true; return { tool: tool.name, input: {} }; };
	let world = await World.open(net.machine());
	await world.say("main", "work");
	await world.pass(5_000);
	for (let at = 0; at < times; at++) { world = await world.crash(); await world.still(); }
	await world.pass(MINUTE);
	assert.equal((await failed(world))?.reason, "model_error");
	net.down = false;
	const asked = net.shown.length;
	await world.pass(3 * MINUTE);
	assert.equal(await failed(world), undefined);
	const said = net.shown.slice(asked).at(-1)!.join("\n");
	const notes = (await world.heard("main")).filter(({ text }) => text.includes("Check what they did"));
	await world.close();
	return { said, notes };
}
const slow = (more: Partial<ToolRegistration> = {}) => ({
	name: "move_money", description: "x", parameters: { type: "object", properties: {} }, ...more,
	execute: more.execute ?? ((_input: unknown, _api: unknown, { abortSignal }: Context) => new Promise((_, reject) => abortSignal?.addEventListener("abort", () => reject(new Error("closed"))))),
}) as unknown as ToolRegistration;

test("a call that a crash cut off: the transcript itself says that it may have run, so nothing is added", async () => {
	const { said, notes } = await cutOff(slow(), 1);
	assert.match(said, /Tool move_money was interrupted and may have partially run/);
	assert.deepEqual(notes, []);
});

test("where the transcript does not say it, one message does, and tells main to check first", async () => {
	const often = await cutOff(slow({ replay: "safe" }), 8);
	assert.match(often.said, /it is not run again/);
	assert.equal(often.notes.length, 1);
	assert.match(often.notes[0]!.text, /move_money\. Check what they did before you repeat any of them/);
	const caught = await cutOff(slow({
		name: "run_script",
		execute: async () => ({ content: [{ type: "text", text: "script done" }], output: [{ type: "text", text: "script done" }], details: { calls: [{ id: 1, name: "bash", args: "{}", status: "error", error: "Tool bash was interrupted and may have partially run" }] } }),
	} as never), 0);
	assert.equal(caught.notes.length, 1);
	assert.match(caught.notes[0]!.text, /partially run: bash\./);
	// It ran, and its result could not be stored.
	const lost = await cutOff(slow({ execute: async () => ({ content: [{ type: "text", text: "x" }], details: BigInt(1) }) } as never), 0);
	assert.match(lost.said, /Tool result unavailable/);
	assert.equal(lost.notes.length, 1);
	assert.match(lost.notes[0]!.text, /partially run: move_money\./);
});
