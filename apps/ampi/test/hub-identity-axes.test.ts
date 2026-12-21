import "./bound.ts";
// P4 and P5 (docs/current/properties.md) through the hub's public surface only: `ampi hub` runs as its own process on a
// scratch home, and the test speaks the browser's WebSocket protocol to it. Nothing here imports src; the only test
// double is the terminal carrier, as fake-carrier.cjs (the carrier seam over a state file), which hub.json names.
// P4: one Session trace is one Agent; resume keeps it, fork creates a new one. P5: liveness, execution and intervention
// are independent axes; the threads row composes them and each one follows its own input alone.
import assert from "node:assert/strict";
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { applyImmutable, type Op } from "@earendil-works/chord/delta";
import fc from "fast-check";
import { checkProperty } from "./property.ts";

const BIN = join(import.meta.dirname, "..", "bin", "ampi.mjs");
/** The fake terminal carrier the Host agent loads (agentConfig.carrierModule). */
const FAKE_CARRIER = join(import.meta.dirname, "fake-carrier.cjs");
const { replaceFile } = createRequire(import.meta.url)("./fixture-files.cjs") as { replaceFile(file: string, text: string): void };
/** The hub's local Pi Host is named after AMPI_SELF. */
const HOST = "test";
/** How long the hub may take to show a change: the Host reads the carrier every 2 s. A bound, never a wait. */
const SHOWS_MS = 15_000;
/**
 * How long a row's axes may trail its location. The Host agent reads the carrier's layout on each pass but takes
 * program status from carrier events (docs/current/system.md, Rex), so a pass can show a pane's new location with
 * its status one event behind. The event path is the fake carrier's 50 ms state poll, the agent's 100 ms rediscover
 * and one pass; this bound covers it with margin and stays below the agent's 10 s full status refresh, so a row that
 * converges only by that refresh (a lost event) fails. A bound, never a wait.
 */
const CONVERGES_MS = 5_000;

/** A threads row, as a browser reads it: only the fields these invariants name. */
type Row = { id: string; createdAt: number; live?: boolean; activity: string; attention?: unknown[]; location?: { pane?: string }; preview?: string };
type Rows = Record<string, Row>;
type Pane = { pane_id: string; workspace_id: string; tab_id: string; agent: "pi"; agent_status: string; agent_session: { kind: "path"; agent: "pi"; value: string } };

const line = (record: unknown) => `${JSON.stringify(record)}\n`;
const at = (ms: number) => new Date(Date.now() - 60_000 + ms).toISOString();
const user = (id: string, parentId: string | null, text: string, ms: number) => line({ type: "message", id, parentId, timestamp: at(ms), message: { role: "user", content: [{ type: "text", text }], timestamp: Date.parse(at(ms)) } });
const answer = (id: string, parentId: string, ms: number) => line({ type: "message", id, parentId, timestamp: at(ms), message: { role: "assistant", stopReason: "stop", usage: { input: 1, output: 1, cost: { total: 0 } }, timestamp: Date.parse(at(ms)), content: [{ type: "text", text: "Done." }] } });
/** An assistant turn that called a tool and has no result yet: the Session's tail holds an open tool call. */
const calling = (id: string, parentId: string, ms: number) => line({ type: "message", id, parentId, timestamp: at(ms), message: { role: "assistant", stopReason: "toolUse", usage: { input: 1, output: 1, cost: { total: 0 } }, timestamp: Date.parse(at(ms)), content: [{ type: "toolCall", id: `call-${id}`, name: "bash", arguments: { command: "sleep 600" } }] } });
const header = (id: string, extra: Record<string, unknown> = {}) => line({ type: "session", version: 3, id, timestamp: at(0), cwd: "/work", ...extra });

/** A running hub on a scratch home, its Pi Session directory, and the fake carrier's state. */
class Hub {
	/** The threads topic's value, kept as a browser keeps it: the snapshot with every ops frame applied. */
	value: { threads: Rows } = { threads: {} };
	get rows(): Rows { return this.value.threads; }
	#ws!: WebSocket;
	#build = "";
	/** The link key of HOST's Pi source, from the hosts frame. A hub with a second source for the Host refuses the bare Host ID. */
	#link = "";
	#next = 1;
	#replies = new Map<number, (frame: any) => void>();
	#changed = new Set<() => void>();
	readonly sessions: string;
	readonly #state: string;
	child!: ChildProcess;
	readonly home: string;
	private constructor(home: string) {
		this.home = home;
		this.sessions = join(home, "pi", "sessions", "--work--");
		this.#state = join(home, "carrier-state.json");
	}

	static env(home: string): NodeJS.ProcessEnv {
		return {
			HOME: home, AMPI_HOME: home, PI_CODING_AGENT_DIR: join(home, "pi"), AMPI_SELF: HOST, PATH: `${dirname(process.execPath)}:/usr/bin:/bin`,
			FAKE_CARRIER_STATE: join(home, "carrier-state.json"), FAKE_CARRIER_LOG: join(home, "carrier-calls.jsonl"),
		};
	}

	/** Writes `files` (name to contents) as Pi Session files, starts `ampi hub`, and subscribes to the Host's threads. */
	static async start(t: TestContext, files: Record<string, string>, panes: Pane[] = []): Promise<Hub> {
		const home = mkdtempSync(join(tmpdir(), "ampi-identity-"));
		const sessions = join(home, "pi", "sessions", "--work--");
		mkdirSync(sessions, { recursive: true });
		// No model work: Arc never builds on this scratch home.
		writeFileSync(join(home, "pi", "settings.json"), JSON.stringify({ ampi_arc: { auto: false } }));
		for (const [name, text] of Object.entries(files)) writeFileSync(join(sessions, name), text);
		const config = join(home, "hub.json");
		// This machine's Pi Host runs on the fake carrier.
		writeFileSync(config, JSON.stringify({ hosts: [{ id: HOST, label: HOST, kind: "pi-local", agentConfig: { carrierModule: FAKE_CARRIER } }] }));
		const hub = new Hub(home);
		hub.carrier(panes);
		const child = hub.child = spawn(process.execPath, [BIN, "hub", "--port", "0", "--config", config], { env: Hub.env(home), stdio: ["ignore", "pipe", "pipe"] });
		t.after(() => hub.stop(config));
		let output = "";
		const port = await new Promise<string>((resolve, reject) => {
			const seen = (chunk: Buffer) => { output += chunk; const m = /AmPi is running: http:\/\/127\.0\.0\.1:(\d+)/.exec(output); if (m) resolve(m[1]!); };
			child.stdout!.on("data", seen);
			child.stderr!.on("data", seen);
			child.once("exit", (code) => reject(new Error(`ampi hub exited ${code}: ${output}`)));
		});
		const token = readFileSync(join(home, "hub.token"), "utf8").trim();
		hub.#ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { authorization: `Bearer ${token}`, origin: `http://127.0.0.1:${port}` } } as never);
		const built = new Promise<void>((resolve) => {
			hub.#ws.onmessage = (message) => {
				const frame = JSON.parse(String(message.data));
				if (frame.t === "hosts" && !hub.#build) { hub.#build = frame.build; hub.#link = frame.hosts.find((h: { id: string; kind: string; link: string }) => h.id === HOST && h.kind === "pi-local").link; resolve(); }
				if (frame.t === "res") hub.#replies.get(frame.id)?.(frame);
				if (frame.sid !== 1) return;
				if (frame.t === "snap") hub.value = frame.value;
				else if (frame.t === "ops") hub.value = applyImmutable(hub.value, frame.ops as Op[]);
				else return;
				for (const changed of hub.#changed) changed();
			};
		});
		await new Promise((resolve, reject) => { hub.#ws.onopen = resolve; hub.#ws.onerror = reject; });
		await built;
		// The page's first frame names the build it came from; the hub refuses writes from a page that did not.
		hub.#ws.send(JSON.stringify({ t: "hello", build: hub.#build }));
		hub.#ws.send(JSON.stringify({ t: "sub", sid: 1, host: hub.#link, topic: { kind: "threads" } }));
		return hub;
	}

	/** What the fake carrier lists: one workspace and tab, and `panes`. */
	carrier(panes: Pane[]): void {
		replaceFile(this.#state, JSON.stringify({ sessionsDir: this.sessions, workspaces: [{ workspace_id: "w1", label: "work" }], tabs: [{ tab_id: "w1:t1", workspace_id: "w1", label: "main" }], agents: panes }));
	}

	pane(id: string, file: string, status: string): Pane {
		return { pane_id: id, workspace_id: "w1", tab_id: "w1:t1", agent: "pi", agent_status: status, agent_session: { kind: "path", agent: "pi", value: join(this.sessions, file) } };
	}

	/** Resolves with the rows once `holds` is true of them; fails with the last rows after `ms`. */
	until(holds: (rows: Rows) => boolean, what: string, ms = SHOWS_MS): Promise<Rows> {
		return new Promise((resolve, reject) => {
			const check = () => { if (holds(this.rows)) { done(); resolve(this.rows); } };
			const timer = setTimeout(() => { done(); reject(new Error(`the hub never showed ${what} within ${ms} ms; rows: ${JSON.stringify(this.rows, null, 1)}`)); }, ms);
			const done = () => { clearTimeout(timer); this.#changed.delete(check); };
			this.#changed.add(check);
			check();
		});
	}

	request(op: string, args: unknown): Promise<{ ok: boolean; value?: any; error?: { code: string; message: string } }> {
		const id = this.#next++;
		return new Promise((resolve) => {
			this.#replies.set(id, (frame) => { this.#replies.delete(id); resolve(frame); });
			this.#ws.send(JSON.stringify({ t: "req", id, host: this.#link, op, args }));
		});
	}

	async stop(config: string): Promise<void> {
		this.#ws?.close();
		if (this.child.exitCode === null && this.child.signalCode === null) {
			const exited = new Promise((resolve) => this.child.once("exit", resolve));
			this.child.kill("SIGTERM");
			await exited;
		}
		// The hub leaves its Host's Arc service running for the next hub; this scratch home has none.
		spawnSync(process.execPath, [BIN, "arc", "stop", "--config", config], { env: Hub.env(this.home), encoding: "utf8" });
		// A hub with a durable source for this machine starts the home's node, which outlives the hub by design.
		const node = join(this.home, "node.pid");
		if (existsSync(node)) try { process.kill(Number(readFileSync(node, "utf8").trim()), "SIGTERM"); } catch { /* already gone */ }
		rmSync(this.home, { recursive: true, force: true });
	}
}

const ids = (rows: Rows) => Object.keys(rows).sort();

test("P4: resume keeps the Agent: the resumed Session keeps its id, its start and its one row", async (t) => {
	const hub = await Hub.start(t, { "a.jsonl": header("sess-a") + user("u1", null, "Hello", 1) + answer("a1", "u1", 2), "b.jsonl": header("sess-b") + user("u1", null, "Other", 1) });
	const before = await hub.until((rows) => Boolean(rows["pi:sess-a"] && rows["pi:sess-b"]), "both Sessions");
	assert.equal(before["pi:sess-a"]!.live, false, "the Session is saved, not running");
	const reply = await hub.request("thread.resume", { requestId: randomUUID(), threadId: "pi:sess-a", place: { workspace: "new" } });
	assert.equal(reply.ok, true, JSON.stringify(reply.error));
	assert.equal(reply.value.threadId, "pi:sess-a", "the resume names the same Session");
	const after = await hub.until((rows) => rows["pi:sess-a"]?.live === true, "the resumed Session running");
	assert.deepEqual(ids(after), ids(before), "no new row: the resumed Session is the same Agent");
	assert.equal(after["pi:sess-a"]!.createdAt, before["pi:sess-a"]!.createdAt, "the Agent keeps its start");
	assert.ok(after["pi:sess-a"]!.location?.pane, "the row shows the pane that runs it");
	// The resumed Pi writes its next turn into the same Session file.
	appendFileSync(join(hub.sessions, "a.jsonl"), user("u2", "a1", "Again after resume", 3));
	const turned = await hub.until((rows) => rows["pi:sess-a"]?.preview?.includes("Again after resume") === true, "the resumed turn");
	assert.deepEqual(ids(turned), ids(before), "the resumed turn is still the same Agent");
});

test("P4: a Session resumed outside AmPi is not shown as a new Agent", async (t) => {
	const hub = await Hub.start(t, { "a.jsonl": header("sess-a") + user("u1", null, "Hello", 1) + answer("a1", "u1", 2) });
	const before = await hub.until((rows) => Boolean(rows["pi:sess-a"]), "the Session");
	// The owner runs `pi --session a.jsonl` in a pane of their own; the carrier reports that pane on the same file.
	hub.carrier([hub.pane("w1:p7", "a.jsonl", "idle")]);
	const after = await hub.until((rows) => rows["pi:sess-a"]?.location?.pane === "w1:p7", "the Session in its new pane");
	assert.deepEqual(ids(after), ids(before), "one Session trace, one row");
	assert.equal(after["pi:sess-a"]!.live, true);
	assert.equal(after["pi:sess-a"]!.createdAt, before["pi:sess-a"]!.createdAt);
});

test("P4: fork makes a new Agent and leaves the parent its own", async (t) => {
	const parent = header("sess-a") + user("u1", null, "Hello", 1) + answer("a1", "u1", 2);
	const hub = await Hub.start(t, { "a.jsonl": parent }, []);
	hub.carrier([hub.pane("w1:p1", "a.jsonl", "idle")]);
	const before = await hub.until((rows) => rows["pi:sess-a"]?.live === true, "the parent running");
	// Pi's fork writes a new Session file that names its parent and copies the branch, then the pane runs the fork.
	writeFileSync(join(hub.sessions, "f.jsonl"), header("sess-f", { parentSession: join(hub.sessions, "a.jsonl") }) + user("u1", null, "Hello", 1) + answer("a1", "u1", 2) + user("u3", "a1", "Fork question", 4));
	hub.carrier([hub.pane("w1:p1", "f.jsonl", "idle")]);
	const after = await hub.until((rows) => rows["pi:sess-f"]?.live === true && rows["pi:sess-a"]?.live === false, "the fork running in the pane");
	assert.deepEqual(ids(after), ["pi:sess-a", "pi:sess-f"], "the fork is a second Agent; the parent keeps its row");
	assert.equal(after["pi:sess-a"]!.createdAt, before["pi:sess-a"]!.createdAt, "the parent keeps its start");
	assert.equal(after["pi:sess-f"]!.location?.pane, "w1:p1", "the pane runs the fork now");
	assert.equal(after["pi:sess-a"]!.location, undefined, "the parent no longer claims the pane");
});

/** The carrier input of one Session: no pane, or a pane in one of the carrier's program states. */
const PANE_STATES = ["none", "idle", "working", "blocked"] as const;
type PaneState = (typeof PANE_STATES)[number];
/** Sessions whose tail is complete, then Sessions whose tail holds an open tool call: the file's own execution input. */
const SESSIONS = [false, false, false, true, true, true].map((openCall, i) => ({ id: `sess-${i}`, file: `s${i}.jsonl`, openCall }));

/**
 * The small model. Each axis is a function of its own input alone: liveness of the pane's presence, intervention of a
 * blocked pane, execution of a working pane and the file's tail. A blocked pane waits on its owner: that is
 * intervention, so execution reads idle.
 */
function model(pane: PaneState, openCall: boolean) {
	return { live: pane !== "none", needsYou: pane === "blocked", activity: pane === "working" ? (openCall ? "tools" : "streaming") : "idle" };
}

test("P5: liveness, execution and intervention each follow their own input across generated sequences", async (t) => {
	const files: Record<string, string> = { "clock.jsonl": header("sess-clock") + user("u1", null, "Clock", 1) };
	for (const s of SESSIONS) files[s.file] = header(s.id) + user("u1", null, `Question ${s.id}`, 1) + (s.openCall ? calling("a1", "u1", 2) : answer("a1", "u1", 2));
	const hub = await Hub.start(t, files);
	await hub.until((rows) => ids(rows).length === SESSIONS.length + 1, "every Session");
	let step = 0, lagMs = 0;
	const started = Date.now();
	/** Each Session whose row differs from the model for `panes`, with what the row shows and what the model wants. */
	const mismatches = (rows: Rows, panes: PaneState[]) => SESSIONS.flatMap((s, i) => {
		const row = rows[`pi:${s.id}`], want = model(panes[i]!, s.openCall);
		const shown = row && { live: row.live === true, needsYou: (row.attention?.length ?? 0) > 0, activity: row.activity };
		return JSON.stringify(shown) === JSON.stringify(want) ? [] : [`${s.id}: pane ${panes[i]}, open tool call ${s.openCall}: shows ${JSON.stringify(shown)}, model ${JSON.stringify(want)}`];
	});
	const states = fc.array(fc.constantFrom(...PANE_STATES), { minLength: SESSIONS.length, maxLength: SESSIONS.length });
	await checkProperty(fc.asyncProperty(fc.array(states, { minLength: 1, maxLength: 2 }), async (sequence) => {
		for (const panes of sequence) {
			step++;
			// The clock Session's pane id names the step: one carrier listing carries it with every other pane.
			hub.carrier([hub.pane(`w1:c${step}`, "clock.jsonl", "idle"), ...SESSIONS.flatMap((s, i) => panes[i] === "none" ? [] : [hub.pane(`w1:p${i}`, s.file, panes[i]!)])]);
			const rows = await hub.until((r) => r["pi:sess-clock"]?.location?.pane === `w1:c${step}`, `step ${step}`);
			assert.equal(ids(rows).length, SESSIONS.length + 1, "one row per Session trace, none duplicated");
			// The step's layout is shown; each row's axes converge to the model within CONVERGES_MS, or the step fails.
			const located = Date.now();
			const converged = await hub.until((r) => mismatches(r, panes).length === 0, `step ${step} converged`, CONVERGES_MS)
				.catch(() => assert.fail(`step ${step}: rows never converged to the model within ${CONVERGES_MS} ms:\n${mismatches(hub.rows, panes).join("\n")}`));
			lagMs = Math.max(lagMs, Date.now() - located);
			assert.equal(ids(converged).length, SESSIONS.length + 1, "one row per Session trace, none duplicated");
		}
	}), { numRuns: 10 });
	t.diagnostic(JSON.stringify({ steps: step, ms: Date.now() - started, maxConvergeMs: lagMs }));
});
