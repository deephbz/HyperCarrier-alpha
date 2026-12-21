import "./bound.ts";
import assert from "node:assert/strict";
import { appendFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { isDeepStrictEqual } from "node:util";
import fc from "fast-check";
import WebSocket from "ws";
import { stamp } from "../src/shared/build.ts";
import type { Topic } from "../src/shared/protocol.ts";
import { Browser } from "./helpers.ts";
import { control } from "./pi-fixtures.ts";
import { assistant, iso, line, setup, TOKEN, user } from "./pi-host-fixtures.ts";
import { checkProperty, commandsReplayPath } from "./property.ts";

// The replica contract of published projections (P6, P9), driven black-box through a real hub with one Pi Host.
// A page holds a replica per subscription: the snapshot plus every applied `ops` frame. Generated command sequences
// (fc.commands) subscribe, unsubscribe, write Session records, submit through the Session's control, create a
// Session and drop and reopen the page's socket. After every command, once the Host has published what the command
// changed, the contract must hold. The oracle is self-consistency: the expected value of a replica is what the same
// hub serves a fresh subscriber, not an independent model of Session values (the model holds only the open topics
// and whether the run's Session exists). So the test catches a delta path that diverges from the snapshot path, not
// a snapshot that is wrong in itself.
// - every open subscription's replica deep-equals the snapshot a fresh subscription to the same topic gets;
// - `ops.n` runs 1, 2, 3… after each snapshot, and no `ops` frame comes before one (Browser.gaps stays empty);
// - no open subscription ends, and only a subscription to a Session that does not exist yet is `pending`.
// "Published" is observed, never waited for by time: a fresh subscription shows the last record written to each
// Session, the Session's queued submissions and its row in the Session list.
// The hub is shared: one hub serves every run (it starts in about 1 s); each run opens its own page connection and
// its own new Session.
// The two fixture Sessions only grow, so a replay, which runs one case on a new hub, sees less history, never another
// contract. Carrier fixtures: setup() runs the Host on the fake carrier (pi-fixtures FAKE_CARRIER: the panes that list
// sess-a and sess-b), and submit goes through the fake hc-control socket of sess-a (pi-fixtures control()).
// Budget: 25 runs of at most 12 commands from the fixed seed (property.ts): 10–20 s on the Mac, so exhaustiveOnly.
// Replay a failure with the Replay line the report prints; it carries the counterexample's replayPath:
// AMPI_PROPERTY_SEED=<seed> AMPI_PROPERTY_PATH=<path> AMPI_PROPERTY_COMMANDS=<replayPath> node scripts/run-tests.cjs <this file>

type TopicKey = "threads" | "a" | "b" | "new";
interface Model { subs: TopicKey[]; created: boolean }
interface Written { file: string; id: string; ts: number }
interface Real {
	port: number;
	browser: Browser;
	/** Open sids of `browser`, in the order of `Model.subs`. */
	sids: number[];
	/** Violations of the frame contract on this run's connections. */
	violations: string[];
	run: number;
}

/** The last record written to each Session, by thread ID; shared by every run, as the Sessions are. */
const written = new Map<string, Written>();
let queued = 0, clock = 10, ids = 0;
const SESSION_A = "pi:sess-a", SESSION_B = "pi:sess-b";
const threadOf = (key: Exclude<TopicKey, "threads">, run: number) => (key === "a" ? SESSION_A : key === "b" ? SESSION_B : `pi:sess-n${run}`);
const topicOf = (key: TopicKey, run: number): Topic => (key === "threads" ? { kind: "threads" } : { kind: "thread", threadId: threadOf(key, run) });
const sessionsDir = () => dirname(written.get(SESSION_A)!.file);

/** A page connection whose frames are checked against the contract before Browser applies them. */
function connect(port: number, real: Pick<Real, "violations" | "sids">, keys: () => TopicKey[]): Promise<Browser> {
	return new Promise((resolve, reject) => {
		const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { cookie: `ampi_k_${port}=${TOKEN}` } });
		const snapped = new Set<number>();
		ws.on("message", (data) => {
			const frame = JSON.parse(String(data));
			if (typeof frame.sid !== "number") return;
			const at = real.sids.indexOf(frame.sid);
			const key = at < 0 ? undefined : keys()[at];
			if (frame.t === "snap") snapped.add(frame.sid);
			if (key === undefined) return;
			if (frame.t === "end") real.violations.push(`sid ${frame.sid} (${key}) ended while open: ${frame.reason}`);
			if (frame.t === "pending" && (key !== "new" || snapped.has(frame.sid))) real.violations.push(`sid ${frame.sid} (${key}) pending: ${frame.reason}`);
		});
		ws.once("open", () => {
			ws.send(JSON.stringify({ t: "hello", build: stamp().id }));
			resolve(new Browser(ws));
		});
		ws.once("error", reject);
	});
}

/** Writes one record to a Session the run knows exists. */
function write(threadId: string, kind: "user" | "assistant"): void {
	const prior = written.get(threadId)!;
	const id = `m${++ids}`, n = ++clock;
	appendFileSync(prior.file, kind === "user" ? user(id, prior.id, n, `prompt ${id}`) : assistant(id, prior.id, n, `answer ${id}`));
	written.set(threadId, { file: prior.file, id, ts: Date.parse(iso(n)) });
}

// ---- commands ----

type Step = fc.AsyncCommand<Model, Real>;
/** A command; every one ends by checking the contract once the Host has published its effect. */
function step(name: string, check: (m: Readonly<Model>) => boolean, act: (m: Model, r: Real) => unknown): Step {
	return { check, toString: () => name, run: async (m, r) => { await act(m, r); await published(m, r); } };
}

const subscribe = (key: TopicKey) => step(`subscribe(${key})`, () => true, (m, r) => {
	m.subs.push(key);
	r.sids.push(r.browser.sub("devbox", topicOf(key, r.run)));
});

const unsubscribe = (pick: number) => step(`unsubscribe(#${pick})`, (m) => m.subs.length > 0, (m, r) => {
	const at = pick % m.subs.length;
	m.subs.splice(at, 1);
	const [sid] = r.sids.splice(at, 1);
	r.browser.ws.send(JSON.stringify({ t: "unsub", sid }));
});

const writeTo = (key: Exclude<TopicKey, "threads">, kind: "user" | "assistant") =>
	step(`write(${key}, ${kind})`, (m) => key !== "new" || m.created, (_m, r) => write(threadOf(key, r.run), kind));

const create = step("create", (m) => !m.created, (m, r) => {
	m.created = true;
	const threadId = threadOf("new", r.run), file = join(sessionsDir(), `n${r.run}.jsonl`);
	const id = `m${++ids}`, n = ++clock;
	writeFileSync(file, line({ type: "session", version: 3, id: threadId.slice(3), timestamp: iso(n), cwd: "/work" }) + user(id, null, n, `prompt ${id}`));
	written.set(threadId, { file, id, ts: Date.parse(iso(n)) });
});

const submit = step("submit(a)", () => true, async (_m, r) => {
	const sent = await r.browser.req("devbox", "thread.submit", { threadId: SESSION_A, content: `queued ${++queued}`, whenBusy: "followUp" });
	assert.equal(sent.via, "control");
});

const reconnect = step("reconnect", () => true, async (m, r) => {
	r.browser.ws.close();
	r.sids = [];
	r.browser = await connect(r.port, r, () => m.subs);
	// The page resubscribes what it held, as the web client does on a new socket.
	for (const key of m.subs) r.sids.push(r.browser.sub("devbox", topicOf(key, r.run)));
});

// ---- the check after every command ----

let checker: Browser;

/** The first frame a fresh subscription gets: its snapshot, or why it has none. */
function fresh(topic: Topic): Promise<{ t: string; value?: unknown; reason?: string }> {
	return new Promise((resolve) => {
		const sid = checker.sub("devbox", topic);
		const onFrame = (data: WebSocket.RawData) => {
			const frame = JSON.parse(String(data));
			if (frame.sid !== sid || !["snap", "pending", "end"].includes(frame.t)) return;
			checker.ws.off("message", onFrame);
			checker.ws.send(JSON.stringify({ t: "unsub", sid }));
			resolve(frame);
		};
		checker.ws.on("message", onFrame);
	});
}

/**
 * Waits until a fresh snapshot of `topic` shows every write and submission the test made to it. Each frame on a held
 * subscription to the topic is a publish, and the moment to look again; the held replica itself is never trusted.
 */
function shows(topic: Topic): Promise<void> {
	const threadId = topic.kind === "thread" ? topic.threadId : undefined;
	const want = threadId === undefined ? undefined : written.get(threadId);
	const done = (v: any): boolean =>
		topic.kind === "threads" ? !v.listing && [...written].every(([id, w]) => v.threads[id]?.updatedAt === w.ts)
		: !want || (v.entries?.at(-1)?.id === want.id && (threadId !== SESSION_A || v.inbox?.items.length === queued));
	return new Promise((resolve, reject) => {
		const sid = checker.sub("devbox", topic);
		let looking = false, again = false, over = false;
		const finish = (error?: Error) => {
			over = true;
			clearTimeout(timer);
			checker.ws.off("message", onFrame);
			checker.ws.send(JSON.stringify({ t: "unsub", sid }));
			if (error) reject(error);
			else resolve();
		};
		const look = async () => {
			if (looking) return void (again = true);
			looking = true;
			do {
				again = false;
				const snap = await fresh(topic);
				if (over) return;
				if (snap.t === "snap" && done(snap.value)) return finish();
			} while (again);
			looking = false;
		};
		const onFrame = (data: WebSocket.RawData) => { if (JSON.parse(String(data)).sid === sid) void look(); };
		const timer = setTimeout(() => finish(new Error(`no publish showed the last change to ${JSON.stringify(topic)} within 5 s`)), 5_000);
		checker.ws.on("message", onFrame);
	});
}

async function published(m: Model, r: Real): Promise<void> {
	const keys: TopicKey[] = ["threads", "a", "b", ...(m.created ? (["new"] as const) : [])];
	await Promise.all(keys.map((key) => shows(topicOf(key, r.run))));
	for (const [at, key] of m.subs.entries()) {
		const sid = r.sids[at]!, expected = await fresh(topicOf(key, r.run));
		if (expected.t === "end") assert.fail(`a fresh ${key} subscription ended: ${expected.reason}`);
		if (expected.t === "pending") {
			assert.equal(key, "new", `only a Session not yet created is pending, not ${key}`);
			assert.equal(m.created, false, "a created Session is not pending");
			continue;
		}
		await r.browser.when(() => isDeepStrictEqual(r.browser.values.get(sid), expected.value), 5_000, `sid ${sid} (${key}) replica = fresh snapshot`).catch(() => {
			assert.deepEqual(r.browser.values.get(sid), expected.value, `sid ${sid} (${key}): the replica differs from a fresh snapshot`);
		});
	}
	assert.deepEqual(r.browser.gaps, [], "ops frames run 1, 2, 3… after a snapshot");
	assert.deepEqual(r.violations, [], "no open subscription ends; only a Session not yet created is pending");
}

test("P6/P9: a page's replicas equal fresh snapshots under any order of subscribe, unsubscribe, writes, submits and reconnects", async (t) => {
	const { f, port, browser } = await setup(t);
	checker = browser;
	const sessionControl = await control(f, f.sessionA, { queue: true });
	t.after(() => sessionControl.close());
	written.set(SESSION_A, { file: f.sessionA, id: "r1", ts: Date.parse(iso(3)) });
	written.set(SESSION_B, { file: f.sessionB, id: "u1", ts: Date.parse(iso(1)) });
	await shows({ kind: "threads" });

	const key = fc.constantFrom<TopicKey>("threads", "a", "b", "new");
	const commands = fc.commands<Model, Real, false>(
		// Subscriptions and writes dominate, so most runs hold several replicas through several publishes.
		[
			fc.oneof(
				{ weight: 4, arbitrary: key.map(subscribe) },
				{ weight: 1, arbitrary: fc.nat(11).map(unsubscribe) },
				{ weight: 5, arbitrary: fc.tuple(fc.constantFrom<"a" | "b" | "new">("a", "b", "new"), fc.constantFrom<"user" | "assistant">("user", "assistant")).map(([k, kind]) => writeTo(k, kind)) },
				{ weight: 1, arbitrary: fc.constant(create) },
				{ weight: 1, arbitrary: fc.constant(submit) },
				{ weight: 1, arbitrary: fc.constant(reconnect) },
			),
		],
		// A commands counterexample replays only with its replayPath beside the seed and path; the printed Replay line carries all three.
		{ maxCommands: 12, size: "max", replayPath: commandsReplayPath() },
	);
	let runs = 0;
	const started = Date.now();
	await checkProperty(
		fc.asyncProperty(commands, async (cmds) => {
			const run = ++runs;
			const real: Real = { port, browser: undefined as unknown as Browser, sids: [], violations: [], run };
			const model: Model = { subs: [], created: false };
			real.browser = await connect(port, real, () => model.subs);
			try {
				await fc.asyncModelRun(() => ({ model, real }), cmds);
			} finally {
				real.browser.ws.close();
			}
		}),
		{ numRuns: 25 },
	);
	t.diagnostic(`${runs} runs in ${Date.now() - started} ms`);
	assert.ok(runs > 0, "the property ran no case: a replay path needs AMPI_PROPERTY_COMMANDS, the counterexample's replayPath");
});
