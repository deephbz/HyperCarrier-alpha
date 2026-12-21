// Relaunch scenarios (pi-backend.md section 5): the agent stops Pi in its pane and starts it again on the same Session
// file. Purpose: one set of agent-level scenarios that runs in two worlds. pi-relaunch.test.ts runs them on real
// processes (exhaustive lane); pi-relaunch-sim.test.ts runs the same agent, fake carrier and fake Pi scripts in a
// simulated process table on a virtual clock (test/proc-sim.ts, fast lane). Scope: the remote agent's relaunch and the
// sends it holds or refuses; the hub's thread.relaunch is pi-relaunch-host.test.ts.
// A fake Pi is a process: its own control socket and descriptor, a SIGTERM handler, and a request log.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { test, type TestContext } from "node:test";
import { controlStamp } from "../src/shared/build.ts";
import { SCHEMA as CONTROL_PROTOCOL } from "@hypercarrier/pi-hc-control/endpoint";
import { type Fixture, type Frame, piStart } from "./pi-fixtures.ts";

// The fake Pi. FAKE_PI options: agentDir, sessionId, log, stamp, idle, queue (submits queue as during a turn),
// termDelayMs, ignoreTerm, deliverOnTerm (queued submissions written to the Session file before it exits).
export const FAKE_PI = `#!${process.execPath}
const fs = require("fs"), path = require("path"), net = require("net"), crypto = require("crypto");
const o = JSON.parse(process.env.FAKE_PI || "{}");
const argv = process.argv.slice(2), file = path.resolve(argv[argv.indexOf("--session") + 1]);
const dir = path.join(o.agentDir, "hc-control"), sock = path.join(dir, o.sessionId + ".sock"), desc = path.join(dir, o.sessionId + ".json");
const nonce = crypto.randomUUID(), subs = [];
const log = (r) => fs.appendFileSync(o.log, JSON.stringify({ pid: process.pid, nonce, ...r }) + "\\n");
fs.mkdirSync(dir, { recursive: true });
try { fs.rmSync(sock, { force: true }); } catch {}
const server = net.createServer((c) => {
  let buf = "";
  c.setEncoding("utf8");
  c.on("error", () => {});
  c.on("data", (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf("\\n")) >= 0) {
      const req = JSON.parse(buf.slice(0, i));
      buf = buf.slice(i + 1);
      let reply;
      if (req.op === "status") {
        const queued = subs.filter((s) => s.state === "queued");
        reply = { id: req.id, ok: true, value: { sessionId: o.sessionId, sessionFile: file, nonce, idle: o.idle ?? true, compacting: false,
          pending: { steer: queued.filter((s) => s.deliverAs === "steer").length, followUp: queued.filter((s) => s.deliverAs === "followUp").length }, submissions: subs, stamp: o.stamp } };
      } else if (req.op === "submit") {
        log({ op: "submit", text: req.text });
        if (o.queue) {
          const s = { submission: "sub-" + (subs.length + 1), deliverAs: req.deliverAs, state: "queued", at: Date.now(), text: req.text };
          subs.push(s);
          reply = { id: req.id, ok: true, evidence: "admitted", submission: s.submission };
        } else reply = { id: req.id, ok: true, evidence: "admitted", entryId: "e-" + nonce.slice(0, 4) };
      } else reply = { id: req.id, ok: false, error: { code: "bad_op", message: "?" } };
      c.write(JSON.stringify(reply) + "\\n");
    }
  });
});
server.listen(sock, () => {
  const tmp = desc + "." + process.pid + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify({ schema: o.schema, sessionId: o.sessionId, sessionFile: file, pid: process.pid, nonce, startedAt: Date.now(), version: "test" }));
  fs.renameSync(tmp, desc);
  log({ ev: "start", argv });
});
process.on("SIGTERM", () => {
  log({ ev: "term" });
  if (o.ignoreTerm) return;
  setTimeout(() => {
    for (const s of subs.filter((s) => s.state === "queued").slice(0, o.deliverOnTerm || 0))
      fs.appendFileSync(file, JSON.stringify({ type: "message", id: "u-" + s.submission, message: { role: "user", content: [{ type: "text", text: s.text }] } }) + "\\n");
    try { if (JSON.parse(fs.readFileSync(desc, "utf8")).nonce === nonce) fs.rmSync(desc); } catch {}
    server.close();
    process.exit(0);
  }, o.termDelayMs || 0);
});
setInterval(() => {}, 1 << 30);
`;

/** The hub's side of one remote agent: its frames, a frame wait, a request that resolves with its ack, and a stop. */
export interface AgentLike {
	readonly frames: Frame[];
	wait(pred: (f: Frame) => boolean, what: string, from?: number, ms?: number): Promise<Frame>;
	request(msg: Frame): Promise<Frame>;
	stop(): void;
}

/** A descriptor a stand-in process holds: /dev/null, a pipe, or a file opened for reading. */
export type Fd = "ignore" | "pipe" | { path: string };

/**
 * The operating system a scenario runs on. Every process, signal, process lookup and wait in a scenario goes through
 * it; the file system is the real temp home in both worlds.
 */
export interface World {
	/** A fresh fixture (pi-fixtures.ts) for this world. */
	fixture(): Fixture;
	/** Starts remote-agent.cjs on fixture `f`, with `cfg` over the fixture defaults (pi-fixtures.ts Agent.start). */
	agent(f: Fixture, cfg: Record<string, unknown>): AgentLike;
	/** Starts `node file ...args`, detached, with `env`; returns its pid. */
	spawnNode(file: string, args: string[], env: Record<string, string | undefined>): number;
	alive(pid: number): boolean;
	kill(pid: number): void;
	/** A live process that the code under test must never signal: the test runner itself. */
	readonly selfPid: number;
	/** The signals `pid` received, where the world can see them; the real world cannot (a wrong one ends the run). */
	signals(pid: number): string[] | undefined;
	/** `ps -o lstart=` of a live process. */
	lstart(pid: number): string;
	/** `ps -o args=` of a live process: its title alone once it set one, as Pi does. */
	psArgs(pid: number): string;
	/** The pid of a process that has exited. */
	deadPid(): number;
	/** A live stand-in process that holds `fds` (fd n is `fds[n]`), for a pane's shell or a shell helper. */
	sleeper(fds: Fd[]): number;
	/** The world's clock, in ms. */
	now(): number;
	/** Resolves with `get()` once it is truthy; files under `f.dir` changing is the real world's wake-up. */
	until<T>(f: Fixture, get: () => T | undefined | false, what: string, ms?: number): Promise<T>;
}
/** A fresh world for one test; it tears itself down after the test. */
export type MkWorld = (t: TestContext) => World;

export const PANE = "w1:p1";
type Piece = { pi?: Record<string, unknown>; args?: string[] };
export type Rig = { f: Fixture; w: World; agent: AgentLike } & ReturnType<typeof installPi>;

/** A fake Pi binary for fixture B in pane w1:p1; the fake carrier's runLine runs it too. `pi()` starts one (`--session <B> ...args`). */
export function installPi(t: TestContext, w: World, f: Fixture, opts: Piece = {}) {
	const bin = join(f.dir, "bin");
	mkdirSync(bin);
	writeFileSync(join(bin, "pi"), FAKE_PI, { mode: 0o755 });
	const logFile = join(f.dir, "pi.jsonl");
	writeFileSync(logFile, "");
	const piOpts = { agentDir: f.agentDir, sessionId: "sess-b", log: logFile, stamp: controlStamp(), schema: CONTROL_PROTOCOL };
	const log = (): Frame[] => readFileSync(logFile, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
	t.after(() => { for (const r of log()) if (r.ev === "start") w.kill(r.pid); });
	const state = f.state;
	state.shellPid = w.selfPid;
	state.piBin = join(bin, "pi");
	state.piOpts = piOpts;
	f.setState(state);
	const pi = async (extra: Record<string, unknown> = {}) => {
		const from = log().length;
		const pid = w.spawnNode(join(bin, "pi"), ["--session", f.sessionB, ...(opts.args ?? [])], { ...process.env, FAKE_PI: JSON.stringify({ ...piOpts, ...opts.pi, ...extra }) });
		const s = f.state;
		s.agents.find((a: any) => a.pane_id === PANE).pi = { pid };
		f.setState(s);
		const started = await w.until(f, () => log().slice(from).find((r) => r.ev === "start"), "the fake Pi");
		return { pid, nonce: started.nonce as string };
	};
	return { log, pi, starts: () => f.carrierCalls().filter((c) => c[0] === "runLine"), lockDir: join(f.agentDir, "hc-control", "relaunches") };
}

/** Relaunch scenarios on the worlds `mk` makes; `label` prefixes each test name. */
export function relaunchScenarios(mk: MkWorld, label = "") {
	/** Fixture B with the fake Pi installed, and an agent. */
	async function rig(t: TestContext, opts: Piece & { cfg?: Record<string, unknown> } = {}): Promise<Rig> {
		const w = mk(t);
		const f = w.fixture();
		const installed = installPi(t, w, f, opts);
		const agent = w.agent(f, { relaunchStopMs: 3000, relaunchControlMs: 3000, shellReadyMs: 1000, ...opts.cfg });
		t.after(() => agent.stop());
		await agent.wait((x) => x.t === "agents" && x.agents.length > 0, "agents");
		return { f, w, agent, ...installed };
	}
	let seq = 100;
	const relaunch = (r: Rig, extra: Frame = {}) => r.agent.request({ t: "relaunch", id: ++seq, requestId: randomUUID(), session: r.f.sessionB, pane: PANE, ...extra });
	const locks = (r: Rig) => (existsSync(r.lockDir) ? readdirSync(r.lockDir).filter((n) => n.includes(".lock")) : []);
	const piStarts = (r: Rig) => r.log().filter((x) => x.ev === "start").length;
	const paneOf = (state: any) => state.agents.find((a: any) => a.pane_id === PANE);
	/** The test runner was never signalled, where the world can tell. */
	const selfUntouched = (r: Rig) => assert.deepEqual(r.w.signals(r.w.selfPid) ?? [], [], "the test runner got no signal");

	test(`${label}pi relaunch: stops Pi in its pane and starts it on the same Session file; a repeat answers from the ledger`, async (t) => {
		const r = await rig(t, { args: ["--model", "p/m1"] });
		const old = await r.pi();
		const check = await relaunch(r, { check: true });
		assert.equal(check.ok, true, JSON.stringify(check.error));
		assert.deepEqual(check.check, { activity: "idle", queued: 0, editorEmpty: true, dropped: ["--model", "p/m1"], control: true });
		assert.equal(r.log().filter((x) => x.ev === "term").length, 0, "check mode stops nothing");

		const requestId = randomUUID();
		const ack = await relaunch(r, { requestId });
		assert.equal(ack.ok, true, JSON.stringify(ack.error));
		assert.equal(ack.evidence, "started");
		assert.deepEqual(ack.stopped, { pid: old.pid, signal: "SIGTERM" });
		assert.deepEqual(ack.dropped, ["--model", "p/m1"]);
		assert.equal(ack.pane, PANE);
		assert.notEqual(ack.nonce, old.nonce);
		assert.equal(r.w.alive(old.pid), false, "the old Pi exited");
		const fresh = r.log().filter((x) => x.ev === "start").at(-1)!;
		assert.deepEqual(fresh.argv, ["--session", resolve(r.f.sessionB)], "only the Session selection repeats");
		assert.equal(fresh.nonce, ack.nonce);
		assert.equal(ack.startedBy, "carrier");
		assert.deepEqual(r.starts(), [["runLine", PANE, piStart(r.f, `--session ${resolve(r.f.sessionB)}`)]]);
		assert.deepEqual(r.f.carrierCalls().filter((c) => c[0] === "type" || c[0] === "keys"), [], "no keys");
		assert.deepEqual(locks(r), [], "the lock is released");

		const repeat = await relaunch(r, { requestId });
		assert.equal(repeat.ok, true);
		assert.equal(repeat.repeat, true);
		assert.equal(r.starts().length, 1, "a repeat starts nothing");
		assert.equal(r.log().filter((x) => x.ev === "term").length, 1, "a repeat stops nothing");
	});

	test(`${label}pi relaunch: refusals before the stop send no signal and leave no answer`, async (t) => {
		const r = await rig(t, { pi: { idle: false } });
		const old = await r.pi();
		assert.equal((await relaunch(r, { requestId: "bad id!" })).error.code, "bad_request");
		const requestId = randomUUID();
		const busy = await relaunch(r, { requestId });
		assert.equal(busy.ok, false);
		assert.equal(busy.error.code, "busy");
		assert.match(busy.error.message, /running a turn/);

		const s = r.f.state;
		const pane = paneOf(s);
		pane.screen = ["─".repeat(40), "half a thought", "─".repeat(40), "~/work", ""].join("\n");
		r.f.setState(s);
		const check = await relaunch(r, { check: true });
		assert.deepEqual({ activity: check.check.activity, editorEmpty: check.check.editorEmpty }, { activity: "working", editorEmpty: false });
		pane.noShell = true;
		r.f.setState(s);
		assert.equal((await relaunch(r, { force: true })).error.code, "no_shell");
		delete pane.noShell;
		pane.agent_session = { kind: "path", agent: "pi", value: r.f.sessionA };
		r.f.setState(s);
		assert.equal((await relaunch(r, { force: true })).error.code, "binding_changed");
		assert.equal(r.log().filter((x) => x.ev === "term").length, 0, "no refusal signals Pi");
		assert.ok(r.w.alive(old.pid));
		assert.deepEqual(locks(r), []);

		// The refused request may run again with force: nothing answered it.
		pane.agent_session = { kind: "path", agent: "pi", value: r.f.sessionB };
		delete pane.screen;
		r.f.setState(s);
		const forced = await relaunch(r, { requestId, force: true });
		assert.equal(forced.ok, true, JSON.stringify(forced.error));
		assert.equal(forced.repeat, undefined);
	});

	test(`${label}pi relaunch: queued submissions settle from the Session file; stop_timeout and start refusals`, async (t) => {
		await t.test("queued: delivered by the file, the rest returned", async (t) => {
			const r = await rig(t, { pi: { idle: false, queue: true, deliverOnTerm: 1 } });
			await r.pi();
			for (const [id, text] of [[1, "first"], [2, "second"]] as const) {
				const sent = await r.agent.request({ t: "submit", id, session: r.f.sessionB, pane: PANE, text, deliverAs: "followUp" });
				assert.equal(sent.ok, true, JSON.stringify(sent.error));
			}
			assert.equal((await relaunch(r, { check: true })).check.queued, 2);
			const ack = await relaunch(r, { force: true });
			assert.equal(ack.ok, true, JSON.stringify(ack.error));
			assert.deepEqual({ delivered: ack.delivered, returned: ack.returned }, { delivered: ["sub-1"], returned: ["sub-2"] });
		});
		await t.test("queued: two copies of one text need two messages in the file", async (t) => {
			const r = await rig(t, { pi: { idle: false, queue: true, deliverOnTerm: 1 } });
			await r.pi();
			for (const id of [1, 2]) {
				const sent = await r.agent.request({ t: "submit", id, session: r.f.sessionB, pane: PANE, text: "same", deliverAs: "followUp" });
				assert.equal(sent.ok, true, JSON.stringify(sent.error));
			}
			const ack = await relaunch(r, { force: true });
			assert.equal(ack.ok, true, JSON.stringify(ack.error));
			assert.deepEqual({ delivered: ack.delivered, returned: ack.returned }, { delivered: ["sub-1"], returned: ["sub-2"] });
		});
		await t.test("stop_timeout: Pi ignores SIGTERM; the answer is recorded, sends are refused, nothing re-signals", async (t) => {
			const r = await rig(t, { pi: { ignoreTerm: true }, cfg: { relaunchStopMs: 500 } });
			const old = await r.pi();
			const requestId = randomUUID();
			const ack = await relaunch(r, { requestId });
			assert.equal(ack.ok, false);
			assert.equal(ack.error.code, "stop_timeout");
			assert.deepEqual(ack.stopped, { pid: old.pid, signal: "SIGTERM" });
			assert.ok(r.w.alive(old.pid), "Pi still runs");
			assert.equal(r.starts().length, 0);
			assert.deepEqual(locks(r), []);
			// The signalled Pi is shutting down: no send reaches it while it lives.
			const sent = await r.agent.request({ t: "submit", id: 9, session: r.f.sessionB, pane: PANE, text: "still here", deliverAs: "steer" });
			assert.equal(sent.ok, false);
			assert.equal(sent.error.code, "relaunching");
			assert.equal(r.log().filter((x) => x.op === "submit").length, 0, "nothing reached the old Pi");
			// A retry of the same request repeats the answer; a new check or request reports the pending stop.
			const repeat = await relaunch(r, { requestId });
			assert.equal(repeat.repeat, true);
			assert.equal(repeat.error.code, "stop_timeout");
			assert.equal((await relaunch(r, { check: true })).error.code, "stop_pending");
			assert.equal((await relaunch(r, { force: true })).error.code, "stop_pending");
			assert.equal(r.log().filter((x) => x.ev === "term").length, 1, "SIGTERM once");
			assert.equal(r.starts().length, 0);
		});
		await t.test("holdMs: a held send ends before its sender stops waiting; it never reaches Pi later", async (t) => {
			const r = await rig(t, { pi: { termDelayMs: 1500 } });
			await r.pi();
			const run = relaunch(r);
			await r.w.until(r.f, () => r.log().some((x) => x.ev === "term"), "the stop signal");
			const t0 = r.w.now();
			const sent = await r.agent.request({ t: "submit", id: 11, session: r.f.sessionB, pane: PANE, text: "too late", deliverAs: "steer", holdMs: 300 });
			assert.equal(sent.ok, false);
			assert.equal(sent.error.code, "relaunching");
			assert.ok(r.w.now() - t0 < 1200, "the hold ended at holdMs");
			const done = await run;
			assert.equal(done.ok, true, JSON.stringify(done.error));
			assert.equal(r.log().filter((x) => x.op === "submit").length, 0, "the refused send reached no Pi");
		});
		await t.test("start refused: Pi stopped, the carrier did not type the start", async (t) => {
			const r = await rig(t);
			await r.pi();
			const s = r.f.state;
			s.runLineError = "refused";
			r.f.setState(s);
			const ack = await relaunch(r);
			assert.equal(ack.ok, false);
			assert.equal(ack.error.code, "start_refused");
			assert.equal(ack.error.message, "Pi stopped and did not start again: the carrier refused to type the start into the pane");
			assert.equal(ack.error.detail, "carrier_refused: refused: fake runLine error");
			assert.equal(ack.error.command, piStart(r.f, `--session ${resolve(r.f.sessionB)}`));
			assert.equal(ack.stopped.signal, "SIGTERM");
			assert.deepEqual(locks(r), []);
		});
	});

	test(`${label}pi relaunch: AmPi starts Pi only at a bare, settled shell prompt (plan D3)`, async (t) => {
		await t.test("refused: the shell line holds text; nothing typed", async (t) => {
			const r = await rig(t, { cfg: { shellReadyMs: 600 } });
			await r.pi();
			const s = r.f.state;
			paneOf(s).line = { left: "echo SHOULD_NOT_", right: "RUN" };
			r.f.setState(s);
			const ack = await relaunch(r);
			assert.equal(ack.ok, false, JSON.stringify(ack));
			assert.equal(ack.error.code, "start_refused");
			assert.match(ack.error.detail, /^shell_line_not_empty: /);
			assert.equal(ack.error.command, piStart(r.f, `--session ${resolve(r.f.sessionB)}`));
			assert.deepEqual(r.starts(), [], "nothing typed");
			assert.equal(paneOf(r.f.state).ran, undefined, "the shell ran nothing");
			assert.equal(piStarts(r), 1);
			assert.deepEqual(locks(r), []);
		});
		await t.test("refused: a program other than the shell holds the terminal; nothing typed", async (t) => {
			const r = await rig(t, { cfg: { shellReadyMs: 600 } });
			await r.pi();
			const s = r.f.state;
			s.foregroundProgram = { pid: r.w.selfPid, name: "fzf" };
			r.f.setState(s);
			const ack = await relaunch(r);
			assert.equal(ack.ok, false, JSON.stringify(ack));
			assert.equal(ack.error.code, "start_refused");
			assert.match(ack.error.detail, /^shell_not_foreground: /);
			assert.deepEqual(r.starts(), []);
			assert.equal(piStarts(r), 1);
		});
		await t.test("twice in a row in one pane: each relaunch stops the Pi the last one started", async (t) => {
			const r = await rig(t);
			await r.pi();
			const first = await relaunch(r);
			assert.equal(first.evidence, "started", JSON.stringify(first));
			const second = await relaunch(r);
			assert.equal(second.evidence, "started", JSON.stringify(second));
			assert.notEqual(second.nonce, first.nonce);
			assert.equal(second.stopped.pid, r.log().filter((x) => x.ev === "start")[1].pid);
			assert.equal(piStarts(r), 3);
			assert.equal(r.starts().length, 2);
		});
		await t.test("the carrier names the Session file by another path; check and proof compare the file, not the spelling", async (t) => {
			// The agent's first pass saw the real path, so it is canonical; the carrier's resume record then names the file
			// through a link to the sessions directory, as a Pi that runs with an overlay agent dir does.
			const r = await rig(t);
			const link = join(r.f.dir, "linked-sessions");
			symlinkSync(join(r.f.agentDir, "sessions"), link);
			const s = r.f.state;
			s.spellings = { [resolve(r.f.sessionB)]: join(link, "--work--", "b.jsonl") };
			r.f.setState(s);
			await r.pi();
			const check = await relaunch(r, { check: true });
			assert.equal(check.ok, true, JSON.stringify(check.error));
			const ack = await relaunch(r);
			assert.equal(ack.ok, true, JSON.stringify(ack.error));
			assert.equal(ack.evidence, "started", JSON.stringify(ack));
			assert.equal(ack.warning, undefined);
		});
		await t.test("unknown: AmPi typed the start, but Pi never reports itself in the pane", async (t) => {
			const r = await rig(t, { cfg: { relaunchControlMs: 800, agentStartMs: 800 } });
			await r.pi();
			const s = r.f.state;
			s.typedUndetected = true;
			r.f.setState(s);
			const ack = await relaunch(r);
			assert.equal(ack.ok, true, JSON.stringify(ack.error));
			assert.equal(ack.evidence, "unknown");
			assert.equal(ack.startedBy, "carrier");
			assert.match(ack.warning, /did not report itself/);
			assert.deepEqual(locks(r), []);
		});
	});

	/**
	 * A Pi outside any pane, as a real one looks: it runs `pi --session <file>` and sets `process.title = "pi"`, so `ps`
	 * shows `pi` alone. With `control`, it has a live descriptor for the file in the default agent dir's hc-control (a
	 * Herdr Pi seen from a hub with another agent dir); `targets` are the carrier targets the descriptor names.
	 */
	async function holder(t: TestContext, r: Rig, file: string, control?: { targets?: Frame[] }): Promise<number> {
		const dir = join(r.f.dir, "elsewhere");
		mkdirSync(dir, { recursive: true });
		writeFileSync(join(dir, "pi"), `#!${process.execPath}\nprocess.title = "pi";\nsetInterval(() => {}, 1 << 30);\n`, { mode: 0o755 });
		const pid = r.w.spawnNode(join(dir, "pi"), ["--session", file], { ...process.env });
		t.after(() => r.w.kill(pid));
		await r.w.until(r.f, () => r.w.psArgs(pid) === "pi", "ps to show the holder as `pi` alone");
		if (control) {
			const hcDir = join(r.f.dir, ".pi", "agent", "hc-control");
			mkdirSync(hcDir, { recursive: true });
			writeFileSync(join(hcDir, `holder-${pid}.json`), JSON.stringify({ schema: CONTROL_PROTOCOL, sessionId: `holder-${pid}`, sessionFile: file, pid, nonce: `n-${pid}`,
				startedAt: new Date(r.w.now()).toISOString(), ...(control.targets ? { carrierTargets: control.targets } : {}) }));
		}
		return pid;
	}
	const gone = (r: Rig, pid: number) => { r.w.kill(pid); return r.w.until(r.f, () => !r.w.alive(pid), `pid ${pid} gone`); };

	test(`${label}pi one live Pi per Session file: Resume refuses while a live control in another agent dir holds the file; a reused pid does not`, async (t) => {
		const r = await rig(t);
		const fileC = join(r.f.dir, "agent", "sessions", "--work--", "c.jsonl");
		writeFileSync(fileC, `${JSON.stringify({ type: "session", id: "sess-c", cwd: "/work" })}\n`);
		const resume = () => r.agent.request({ t: "spawn", id: ++seq, requestId: randomUUID(), resume: fileC, cwd: "/work", label: "work" });
		const creates = () => r.f.carrierCalls().filter((c) => c[0] === "create").length;
		const hcDir = join(r.f.dir, ".pi", "agent", "hc-control");

		// A Pi in another carrier, with its control in ~/.pi/agent/hc-control (not this agent's dir), holds C.
		const herdr = await holder(t, r, fileC, { targets: [{ carrier: "herdr", target: "w9:p3" }] });
		const refused = await resume();
		assert.equal(refused.ok, false);
		assert.equal(refused.error.code, "already_running");
		assert.match(refused.error.message, new RegExp(`pid ${herdr}; runs in herdr w9:p3; its control is in .*\\.pi/agent/hc-control\\).*started nothing`));
		assert.equal(creates(), 0, "no pane is made");

		// The Pi died, and its pid now belongs to a process that started after the descriptor: not a holder.
		await gone(r, herdr);
		const reused = await holder(t, r, join(r.f.dir, "unrelated.jsonl"));
		rmSync(join(hcDir, `holder-${herdr}.json`));
		writeFileSync(join(hcDir, "stale.json"), JSON.stringify({ schema: CONTROL_PROTOCOL, sessionId: "stale", sessionFile: fileC, pid: reused, nonce: "n-stale", startedAt: "2026-01-01T00:00:00.000Z" }));
		const resumed = await resume();
		assert.equal(resumed.ok, true, JSON.stringify(resumed.error));
		assert.equal(creates(), 1);
		const cPi = await r.w.until(r.f, () => r.log().find((x) => x.ev === "start" && x.argv[1] === resolve(fileC)), "the resumed Pi");
		await gone(r, cPi.pid);
	});

	test(`${label}pi one live Pi per Session file: Relaunch refuses before the stop while a second Pi with a control elsewhere holds the file`, async (t) => {
		const r = await rig(t);
		const old = await r.pi();
		const second = await holder(t, r, resolve(r.f.sessionB), {});
		const check = await relaunch(r, { check: true });
		assert.equal(check.error?.code, "already_running", JSON.stringify(check));
		assert.match(check.error.message, new RegExp(`pid ${second}; its control is in `));
		const refused = await relaunch(r);
		assert.equal(refused.ok, false);
		assert.equal(refused.error.code, "already_running");
		assert.match(refused.error.message, new RegExp(`pid ${second}\\b`));
		assert.equal(r.log().filter((x) => x.ev === "term").length, 0, "the pane's Pi got no signal");
		assert.equal(r.w.alive(old.pid), true);
		assert.deepEqual(r.starts().filter((c) => c[1] === PANE), [], "nothing was typed in the pane");
		assert.deepEqual(locks(r), [], "the refusal leaves no lock");

		// With the second Pi gone (its descriptor left behind), Relaunch proceeds.
		await gone(r, second);
		const ack = await relaunch(r);
		assert.equal(ack.ok, true, JSON.stringify(ack.error));
		assert.equal(ack.evidence, "started");
	});

	test(`${label}pi relaunch race: a retry of the same requestId joins the run in flight; one stop, one start`, async (t) => {
		const r = await rig(t, { pi: { termDelayMs: 400 } });
		await r.pi();
		const requestId = randomUUID();
		const [a, b] = await Promise.all([relaunch(r, { requestId }), relaunch(r, { requestId })]);
		assert.equal(a.ok, true, JSON.stringify(a.error));
		assert.deepEqual({ ...b, id: a.id, at: a.at }, a, "both acks carry the same result");
		assert.equal(r.starts().length, 1);
		assert.equal(r.log().filter((x) => x.ev === "term").length, 1);
	});

	test(`${label}pi relaunch race: one writer per Session across requestIds and agents; held sends reach the new Pi`, async (t) => {
		const r = await rig(t, { pi: { termDelayMs: 600 } });
		const old = await r.pi();
		const second = r.w.agent(r.f, { relaunchStopMs: 3000 });
		t.after(() => second.stop());
		await second.wait((x) => x.t === "agents" && x.agents.length > 0, "second agent");
		const first = relaunch(r);
		await r.w.until(r.f, () => locks(r).length > 0, "the lock");
		const [here, there] = await Promise.all([
			relaunch(r),
			second.request({ t: "relaunch", id: 1, requestId: randomUUID(), session: r.f.sessionB, pane: PANE }),
		]);
		assert.equal(here.error?.code, "relaunching", "another requestId in the same agent");
		assert.equal(there.error?.code, "relaunching", "another agent sees the lock");
		// Sends meanwhile: the running agent holds them for the new Pi; the other agent refuses (it never types keys).
		const held = r.agent.request({ t: "submit", id: 50, session: r.f.sessionB, pane: PANE, text: "after the restart", deliverAs: "steer" });
		const refused = await second.request({ t: "submit", id: 2, session: r.f.sessionB, pane: PANE, text: "elsewhere", deliverAs: "steer" });
		assert.equal(refused.error?.code, "relaunching");
		const done = await first;
		assert.equal(done.ok, true, JSON.stringify(done.error));
		const sent = await held;
		assert.equal(sent.ok, true, JSON.stringify(sent.error));
		const submits = r.log().filter((x) => x.op === "submit");
		assert.deepEqual(submits.map((x) => [x.text, x.nonce]), [["after the restart", done.nonce]], "the held send reached the new Pi only");
		assert.notEqual(done.nonce, old.nonce);
		assert.equal(r.starts().length, 1);
		assert.equal(r.f.carrierCalls().filter((c) => c[0] === "type" || c[0] === "keys").length, 0, "no keys");
	});

	test(`${label}pi relaunch race: a dead writer's lock is taken over at its step; a recorded pid is never signalled again`, async (t) => {
		const plant = (r: Rig, requestId: string, rec: Record<string, unknown>) => {
			// The dead writer stopped the pane's Pi: the pane shows its shell.
			const st = r.f.state;
			paneOf(st).pi = { pid: r.w.deadPid() };
			r.f.setState(st);
			mkdirSync(r.lockDir, { recursive: true });
			const name = createHash("sha256").update(resolve(r.f.sessionB)).digest("hex").slice(0, 32);
			writeFileSync(join(r.lockDir, `${name}.lock`), JSON.stringify({ requestId, session: resolve(r.f.sessionB), pane: PANE, name: PANE, writer: { pid: r.w.deadPid(), nonce: "dead-writer", start: "x" }, oldNonce: "old", queued: [], size: 0, ...rec }));
		};
		await t.test("at stopping, the recorded pid is a live process of another start time: it is not signalled", async (t) => {
			const r = await rig(t);
			const requestId = randomUUID();
			// selfPid is this test runner: a wrong signal would end the test (or show in the simulated one's signals).
			plant(r, requestId, { state: "stopping", pid: r.w.selfPid, start: "Thu Jan  1 00:00:00 1970" });
			const ack = await relaunch(r, { requestId });
			assert.equal(ack.ok, true, JSON.stringify(ack.error));
			assert.equal(ack.evidence, "started");
			assert.equal(r.starts().length, 1);
			selfUntouched(r);
		});
		await t.test("at stopped: the takeover starts Pi once", async (t) => {
			const r = await rig(t);
			const requestId = randomUUID();
			plant(r, requestId, { state: "stopped", pid: r.w.deadPid(), returned: [], delivered: [] });
			const other = await relaunch(r);
			assert.equal(other.ok, true, "another requestId takes the dead writer's lock over too");
			assert.equal(r.starts().length, 1);
			const again = await relaunch(r, { requestId });
			assert.equal(again.repeat, true, "the original requestId reads the answer");
			assert.equal(r.starts().length, 1);
		});
		await t.test("at starting: no second start", async (t) => {
			const r = await rig(t);
			const requestId = randomUUID();
			plant(r, requestId, { state: "starting", pid: r.w.deadPid() });
			const ack = await relaunch(r, { requestId });
			assert.equal(ack.ok, false);
			assert.equal(ack.error.code, "outcome_unknown");
			assert.equal(r.starts().length, 0);
			assert.deepEqual(locks(r), []);
		});
		await t.test("a live writer's lock is refused", async (t) => {
			const r = await rig(t);
			await r.pi();
			mkdirSync(r.lockDir, { recursive: true });
			const name = createHash("sha256").update(resolve(r.f.sessionB)).digest("hex").slice(0, 32);
			writeFileSync(join(r.lockDir, `${name}.lock`), JSON.stringify({ requestId: randomUUID(), session: resolve(r.f.sessionB), pane: PANE, state: "stopping", writer: { pid: r.w.selfPid, nonce: "live-writer", start: r.w.lstart(r.w.selfPid) } }));
			assert.equal((await relaunch(r)).error?.code, "relaunching");
			assert.equal((await r.agent.request({ t: "submit", id: 3, session: r.f.sessionB, pane: PANE, text: "x", deliverAs: "steer" })).error?.code, "relaunching");
			assert.equal(r.log().filter((x) => x.ev === "term").length, 0);
			selfUntouched(r);
		});
	});
}
