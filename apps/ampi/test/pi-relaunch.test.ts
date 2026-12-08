import "./bound.ts";
// Relaunch (pi-backend.md section 5): the agent stops Pi in its pane and starts it again on the same Session file.
// A fake Pi is a real process: its own control socket and descriptor, a SIGTERM handler, and a request log.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { closeSync, copyFileSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test, type TestContext } from "node:test";
import { controlStamp } from "../src/shared/build.ts";
import { SCHEMA as CONTROL_PROTOCOL } from "@hypercarrier/pi-hc-control/endpoint";
import { Agent, type Fixture, fixture, type Frame } from "./pi-fixtures.ts";
import { setup } from "./pi-host-fixtures.ts";
import { PiHost } from "../src/pi/host.ts";

// The fake Pi. FAKE_PI options: agentDir, sessionId, log, stamp, idle, queue (submits queue as during a turn),
// termDelayMs, ignoreTerm, deliverOnTerm (queued submissions written to the Session file before it exits).
const FAKE_PI = `#!${process.execPath}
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

type Rig = { f: Fixture; agent: Agent } & ReturnType<typeof installPi>;

const PANE = "w1:p1";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

async function until<T>(get: () => T | undefined | false, what: string, ms = 5000): Promise<T> {
	for (const end = Date.now() + ms; ; await sleep(30)) {
		const v = get();
		if (v) return v;
		if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
	}
}

/** A fake Pi binary for fixture B in pane w1:p1; `agent start` in Herdr runs it too. `pi()` starts one (`--session <B> ...args`). */
function installPi(t: TestContext, f: Fixture, opts: { pi?: Record<string, unknown>; args?: string[] } = {}) {
	const bin = join(f.dir, "bin");
	mkdirSync(bin);
	writeFileSync(join(bin, "pi"), FAKE_PI, { mode: 0o755 });
	const logFile = join(f.dir, "pi.jsonl");
	writeFileSync(logFile, "");
	const piOpts = { agentDir: f.agentDir, sessionId: "sess-b", log: logFile, stamp: controlStamp(), schema: CONTROL_PROTOCOL };
	const log = (): Frame[] => readFileSync(logFile, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
	t.after(() => { for (const r of log()) if (r.ev === "start") try { process.kill(r.pid, "SIGKILL"); } catch {} });
	const state = f.state;
	state.shellPid = process.pid;
	state.piBin = join(bin, "pi");
	state.piOpts = piOpts;
	f.setState(state);
	const pi = async (extra: Record<string, unknown> = {}) => {
		const from = log().length;
		const child = spawn(process.execPath, [join(bin, "pi"), "--session", f.sessionB, ...(opts.args ?? [])], { detached: true, stdio: "ignore", env: { ...process.env, FAKE_PI: JSON.stringify({ ...piOpts, ...opts.pi, ...extra }) } });
		child.unref();
		const s = f.state;
		s.agents.find((a: any) => a.pane_id === PANE).pi = { pid: child.pid };
		f.setState(s);
		const started = await until(() => log().slice(from).find((r) => r.ev === "start"), "the fake Pi");
		return { pid: child.pid!, nonce: started.nonce as string };
	};
	return { log, pi, starts: () => f.herdrCalls().filter((c) => c[0] === "agent" && c[1] === "start"), lockDir: join(f.agentDir, "hc-control", "relaunches") };
}

/** Fixture B with the fake Pi installed, and an agent. */
async function rig(t: TestContext, opts: { pi?: Record<string, unknown>; args?: string[]; cfg?: Record<string, unknown> } = {}): Promise<Rig> {
	const f = fixture();
	const installed = installPi(t, f, opts);
	const agent = Agent.start(f, { relaunchStopMs: 3000, relaunchControlMs: 3000, shellReadyMs: 1000, ...opts.cfg });
	t.after(() => agent.stop());
	await agent.wait((x) => x.t === "agents" && x.agents.length > 0, "agents");
	return { f, agent, ...installed };
}

let seq = 100;
const relaunch = (r: Rig, extra: Frame = {}) => r.agent.request({ t: "relaunch", id: ++seq, requestId: randomUUID(), session: r.f.sessionB, pane: PANE, ...extra });
const locks = (r: Rig) => (existsSync(r.lockDir) ? readdirSync(r.lockDir).filter((n) => n.includes(".lock")) : []);

test("pi relaunch: stops Pi in its pane and starts it on the same Session file; a repeat answers from the ledger", async (t) => {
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
	assert.equal(alive(old.pid), false, "the old Pi exited");
	const fresh = r.log().filter((x) => x.ev === "start").at(-1)!;
	assert.deepEqual(fresh.argv, ["--session", resolve(r.f.sessionB)], "only the Session selection repeats");
	assert.equal(fresh.nonce, ack.nonce);
	assert.equal(r.starts().length, 1);
	assert.deepEqual(r.starts()[0].slice(0, 5), ["agent", "start", PANE, "--kind", "pi"]);
	assert.deepEqual(locks(r), [], "the lock is released");

	const repeat = await relaunch(r, { requestId });
	assert.equal(repeat.ok, true);
	assert.equal(repeat.repeat, true);
	assert.equal(r.starts().length, 1, "a repeat starts nothing");
	assert.equal(r.log().filter((x) => x.ev === "term").length, 1, "a repeat stops nothing");
});

test("pi relaunch: Herdr on Linux names processes without argv0; Pi is still found and relaunched", async (t) => {
	const r = await rig(t);
	const old = await r.pi();
	const s = r.f.state;
	s.linuxProcs = true;
	r.f.setState(s);
	const ack = await relaunch(r);
	assert.equal(ack.ok, true, JSON.stringify(ack.error));
	assert.equal(ack.evidence, "started");
	assert.deepEqual(ack.stopped, { pid: old.pid, signal: "SIGTERM" });
});

test("pi relaunch: refusals before the stop send no signal and leave no answer", async (t) => {
	const r = await rig(t, { pi: { idle: false } });
	const old = await r.pi();
	assert.equal((await relaunch(r, { requestId: "bad id!" })).error.code, "bad_request");
	const requestId = randomUUID();
	const busy = await relaunch(r, { requestId });
	assert.equal(busy.ok, false);
	assert.equal(busy.error.code, "busy");
	assert.match(busy.error.message, /running a turn/);

	const s = r.f.state;
	const pane = s.agents.find((a: any) => a.pane_id === PANE);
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
	assert.ok(alive(old.pid));
	assert.deepEqual(locks(r), []);

	// The refused request may run again with force: nothing answered it.
	pane.agent_session = { kind: "path", agent: "pi", value: r.f.sessionB };
	delete pane.screen;
	r.f.setState(s);
	const forced = await relaunch(r, { requestId, force: true });
	assert.equal(forced.ok, true, JSON.stringify(forced.error));
	assert.equal(forced.repeat, undefined);
});

test("pi relaunch: queued submissions settle from the Session file; stop_timeout and start refusals", async (t) => {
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
		assert.ok(alive(old.pid), "Pi still runs");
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
		await until(() => r.log().some((x) => x.ev === "term"), "the stop signal");
		const t0 = Date.now();
		const sent = await r.agent.request({ t: "submit", id: 11, session: r.f.sessionB, pane: PANE, text: "too late", deliverAs: "steer", holdMs: 300 });
		assert.equal(sent.ok, false);
		assert.equal(sent.error.code, "relaunching");
		assert.ok(Date.now() - t0 < 1200, "the hold ended at holdMs");
		const done = await run;
		assert.equal(done.ok, true, JSON.stringify(done.error));
		assert.equal(r.log().filter((x) => x.op === "submit").length, 0, "the refused send reached no Pi");
	});
	await t.test("start refused: Pi stopped, Herdr did not start it", async (t) => {
		const r = await rig(t);
		await r.pi();
		const s = r.f.state;
		s.startError = "invalid_params";
		r.f.setState(s);
		const ack = await relaunch(r);
		assert.equal(ack.ok, false);
		assert.equal(ack.error.code, "start_refused");
		assert.equal(ack.error.message, "Pi stopped and did not start again: Herdr refused to start Pi in the pane");
		assert.equal(ack.error.detail, "herdr_refused: invalid_params: fake start error");
		assert.equal(ack.error.command, `pi --session ${resolve(r.f.sessionB)}`);
		assert.equal(ack.stopped.signal, "SIGTERM");
		assert.deepEqual(locks(r), []);
	});
});

const piStarts = (r: Rig) => r.log().filter((x) => x.ev === "start").length;

test("pi relaunch: a Herdr start refusal before any input is start_refused, never evidence unknown", async (t) => {
	for (const [code, message] of [
		["agent_name_taken", "agent name w1:p1 is already used; candidates: terminal_id=t9 pane_id=w9:p9 workspace_id=w9 tab_id=t cwd=/x status=Idle"],
		["agent_pane_not_found", "agent target pane w1:p1 not found"],
		["agent_start_input_failed", "pty closed"],
	]) {
		await t.test(code, async (t) => {
			const r = await rig(t);
			await r.pi();
			const s = r.f.state;
			Object.assign(s, { startError: code, startErrorMessage: message });
			r.f.setState(s);
			const ack = await relaunch(r);
			assert.equal(ack.ok, false, JSON.stringify(ack));
			assert.equal(ack.error.code, "start_refused");
			assert.equal(ack.error.detail, `herdr_refused: ${code}: ${message}`);
			assert.equal(piStarts(r), 1, "no second Pi");
			assert.deepEqual(locks(r), []);
		});
	}
	await t.test("the stopped Pi still holds its name in this pane: Herdr releases it later, and the start is retried", async (t) => {
		const r = await rig(t, { cfg: { shellReadyMs: 3000 } });
		await r.pi();
		const s = r.f.state;
		s.nameHeldCalls = 3;
		r.f.setState(s);
		const ack = await relaunch(r);
		assert.equal(ack.ok, true, JSON.stringify(ack.error));
		assert.equal(ack.evidence, "started");
		assert.equal(r.starts().length, 4);
		assert.equal(piStarts(r), 2);
	});
	await t.test("Herdr keeps the pane busy: after shellReadyMs the refusal names the cause and gives the command", async (t) => {
		const r = await rig(t, { cfg: { shellReadyMs: 1500 } });
		await r.pi();
		const s = r.f.state;
		Object.assign(s, { shellHelpers: [{ pid: process.pid, argv0: "sqlite3" }], shellArgv0: "-sh" });
		r.f.setState(s);
		const ack = await relaunch(r);
		assert.equal(ack.ok, false, JSON.stringify(ack));
		assert.equal(ack.error.code, "start_refused");
		assert.equal(ack.error.message, "Pi stopped and did not start again: Herdr counts the pane as busy, and AmPi types a start only into zsh, bash, fish");
		assert.match(ack.error.detail, /^shell_unsupported: agent_pane_busy: /);
		assert.equal(ack.error.command, `pi --session ${resolve(r.f.sessionB)}`);
		const asked = r.starts().length;
		assert.ok(asked >= 2 && asked <= 4, `asked again, at most twice a second: ${asked} calls in 1.5 s`);
		assert.equal(piStarts(r), 1);
	});
});

/** A live process that stands in for a pane's shell or a shell helper; `stdio` gives its descriptors. */
function sleeper(t: TestContext, stdio: (number | "ignore" | "pipe")[]) {
	const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1 << 30)"], { stdio });
	t.after(() => child.kill("SIGKILL"));
	return child.pid!;
}
const typedKeys = (r: Rig) => r.f.herdrCalls().filter((c) => c[0] === "pane" && (c[1] === "send-keys" || c[1] === "send-text")).map((c) => c.slice(1).join(" "));
const paneOfRig = (r: Rig) => r.f.state.agents.find((a: any) => a.pane_id === PANE);

test("pi relaunch: a shell helper keeps Herdr busy; AmPi types the start only into a proven shell (fallback)", async (t) => {
	/**
	 * A pane whose shell holds a stand-in terminal, a file named fake-tty (the agent's terminalPattern). `widget`: the
	 * shell reads /dev/null and holds the terminal on fd 3, as zsh does while a zle widget runs. `helper` gives the
	 * helper's descriptors: "coprocess" reads a pipe (zsh-histdb's sqlite3), "stdin" reads the terminal, "fd3" holds it
	 * on fd 3 (fzf in `$(fzf < file)` opens /dev/tty).
	 */
	const shellRig = async (t: TestContext, helper: "coprocess" | "stdin" | "fd3", opts: { widget?: boolean; cfg?: Record<string, unknown> } = {}) => {
		const r = await rig(t, { cfg: { shellSettleMs: 200, terminalPattern: "/fake-tty$", ...opts.cfg } });
		const tty = join(r.f.dir, "fake-tty");
		writeFileSync(tty, "");
		const fd = openSync(tty, "r");
		t.after(() => closeSync(fd));
		const s = r.f.state;
		s.shellPid = sleeper(t, opts.widget ? ["ignore", "ignore", "ignore", fd] : [fd, "ignore", "ignore"]);
		s.shellHelpers = [{ pid: sleeper(t, helper === "coprocess" ? ["pipe", "ignore", "ignore"] : helper === "stdin" ? [fd, "ignore", "ignore"] : ["pipe", "ignore", "ignore", fd]), argv0: helper === "coprocess" ? "sqlite3" : "fzf" }];
		r.f.setState(s);
		return r;
	};
	const started = async (r: Rig) => {
		const ack = await relaunch(r);
		assert.equal(ack.ok, true, JSON.stringify(ack.error));
		assert.equal(ack.evidence, "started", JSON.stringify(ack));
		assert.equal(ack.startedBy, "shell");
		return ack;
	};
	await t.test("taken: Herdr stays busy beside a coprocess; AmPi types the start, proves it, and names Pi", async (t) => {
		const r = await shellRig(t, "coprocess");
		const old = await r.pi();
		const ack = await started(r);
		assert.equal(ack.warning, undefined);
		assert.notEqual(ack.nonce, old.nonce);
		assert.ok(r.starts().length >= 1, "Herdr was asked first");
		const file = resolve(r.f.sessionB);
		assert.deepEqual(typedKeys(r), [`send-text ${PANE} pi --session ${file}`, `send-keys ${PANE} enter`], "no ctrl+u, no ctrl+c");
		assert.deepEqual(paneOfRig(r).ran, [`pi --session ${file}`]);
		assert.deepEqual(r.log().filter((x) => x.ev === "start").at(-1)!.argv, ["--session", file]);
		assert.deepEqual(r.f.herdrCalls().filter((c) => c[0] === "agent" && c[1] === "rename"), [["agent", "rename", PANE, PANE]]);
		assert.deepEqual(locks(r), []);
	});
	await t.test("taken twice in a row in one pane: each relaunch stops the Pi the last one typed", async (t) => {
		const r = await shellRig(t, "coprocess");
		await r.pi();
		const first = await started(r);
		const second = await started(r);
		assert.notEqual(second.nonce, first.nonce);
		assert.equal(second.stopped.pid, r.log().filter((x) => x.ev === "start")[1].pid);
		assert.equal(piStarts(r), 3);
		assert.equal(typedKeys(r).filter((k) => k.endsWith(" enter")).length, 2);
	});
	await t.test("taken: a history autosuggestion after the typed command passes; Enter runs only the command", async (t) => {
		const r = await shellRig(t, "coprocess");
		await r.pi();
		const file = resolve(r.f.sessionB);
		const s = r.f.state;
		paneOfRig({ f: { state: s } } as Rig).suggest = `pi --session ${file} --model other/model`;
		r.f.setState(s);
		await started(r);
		assert.deepEqual(r.log().filter((x) => x.ev === "start").at(-1)!.argv, ["--session", file]);
	});
	await t.test("unknown: AmPi typed the start, but Herdr never shows Pi on the Session", async (t) => {
		const r = await shellRig(t, "coprocess", { cfg: { relaunchControlMs: 800 } });
		await r.pi();
		const s = r.f.state;
		s.typedUndetected = true;
		r.f.setState(s);
		const ack = await relaunch(r);
		assert.equal(ack.ok, true, JSON.stringify(ack.error));
		assert.equal(ack.evidence, "unknown");
		assert.equal(ack.startedBy, "shell");
		assert.match(ack.warning, /typed the start into the pane's shell .*Herdr did not show Pi/);
		assert.deepEqual(locks(r), []);
	});
	await t.test("started with a warning: Herdr does not rename the new Pi, which Pi Team Bright needs", async (t) => {
		const r = await shellRig(t, "coprocess");
		await r.pi();
		const s = r.f.state;
		s.renameError = "agent_not_found";
		r.f.setState(s);
		const ack = await started(r);
		assert.match(ack.warning, new RegExp(`Pi Team Bright cannot read its Herdr activity\\. Run \`herdr agent rename ${PANE} ${PANE}\``));
	});
	for (const [helper, widget, fd] of [["stdin", false, 0], ["fd3", false, 3], ["stdin", true, 0]] as const) {
		await t.test(`refused: a helper holds the pane's terminal on fd ${fd}${widget ? " while the shell runs a widget" : ""}; nothing typed`, async (t) => {
			const r = await shellRig(t, helper, { widget });
			await r.pi();
			const ack = await relaunch(r);
			assert.equal(ack.ok, false, JSON.stringify(ack));
			assert.equal(ack.error.code, "start_refused");
			assert.match(ack.error.message, new RegExp(`fzf \\(pid \\d+\\) in the shell reads the pane's terminal on fd ${fd}$`));
			assert.match(ack.error.detail, /^helper_reads_terminal: agent_pane_busy: /);
			assert.deepEqual(typedKeys(r), [], "nothing typed");
			assert.equal(piStarts(r), 1);
		});
	}
	await t.test("refused: the prompt appears with text that does not end like a prompt; nothing typed", async (t) => {
		const r = await shellRig(t, "coprocess");
		await r.pi();
		const s = r.f.state;
		paneOfRig({ f: { state: s } } as Rig).line = { left: "echo SHOULD_NOT_", right: "RUN" };
		r.f.setState(s);
		const ack = await relaunch(r);
		assert.equal(ack.ok, false, JSON.stringify(ack));
		assert.equal(ack.error.code, "start_refused");
		assert.match(ack.error.detail, /^prompt_unrecognized: /);
		assert.deepEqual(typedKeys(r), []);
		assert.equal(piStarts(r), 1);
	});
	await t.test("refused: someone types after the prompt appeared; in vi mode ctrl+u would keep the text; nothing typed", async (t) => {
		// The owner's zsh uses viins: ctrl+u (vi-kill-line) kills nothing after the owner re-entered insert mode. The old
		// probe (ctrl+u, then an unchanged row) took the text for the prompt and ran "<text>pi --session <file>".
		const r = await shellRig(t, "coprocess", { cfg: { shellSettleMs: 600, promptDrawMs: 100 } });
		await r.pi();
		const s = r.f.state;
		s.viKeymap = true;
		paneOfRig({ f: { state: s } } as Rig).typeAfterExit = { text: "echo SHOULD_NOT_RUN; ", delayMs: 300 };
		r.f.setState(s);
		const ack = await relaunch(r);
		assert.equal(ack.ok, false, JSON.stringify(ack));
		assert.equal(ack.error.code, "start_refused");
		assert.match(ack.error.detail, /^shell_in_use: /);
		assert.deepEqual(typedKeys(r), [], "no keys");
		assert.equal(paneOfRig(r).ran, undefined, "the shell ran nothing");
		assert.equal(piStarts(r), 1);
	});
	await t.test("refused: the typed row is not the prompt plus the command; backspaces remove exactly the typed text", async (t) => {
		const r = await shellRig(t, "coprocess");
		await r.pi();
		const s = r.f.state;
		paneOfRig({ f: { state: s } } as Rig).line = { left: "", right: " >" };
		r.f.setState(s);
		const ack = await relaunch(r);
		assert.equal(ack.ok, false, JSON.stringify(ack));
		assert.match(ack.error.detail, /^shell_line_not_empty: /);
		const command = `pi --session ${resolve(r.f.sessionB)}`;
		assert.deepEqual(typedKeys(r), [`send-text ${PANE} ${command}`, `send-keys ${PANE} ${Array(command.length).fill("backspace").join(" ")}`]);
		assert.deepEqual(paneOfRig(r).line, { left: "", right: " >" }, "the line is as the shell drew it");
		assert.equal(paneOfRig(r).ran, undefined);
	});
	for (const [name, patch, reason] of [
		["a program other than the shell holds the terminal", { foregroundGroup: 1 }, "shell_not_foreground"],
		["the shell is not zsh, bash or fish", { shellArgv0: "-sh" }, "shell_unsupported"],
	] as const) {
		await t.test(`refused: ${name}; nothing typed`, async (t) => {
			const r = await shellRig(t, "coprocess", { cfg: { shellReadyMs: 600 } });
			await r.pi();
			const s = r.f.state;
			Object.assign(s, patch);
			r.f.setState(s);
			const ack = await relaunch(r);
			assert.equal(ack.ok, false, JSON.stringify(ack));
			assert.match(ack.error.detail, new RegExp(`^${reason}: agent_pane_busy: `));
			assert.deepEqual(typedKeys(r), []);
		});
	}
	await t.test("refused: a Session path that needs shell quoting is never typed; the command quotes it", async (t) => {
		const r = await shellRig(t, "coprocess");
		const quoted = join(dirname(r.f.sessionB), "b two.jsonl");
		copyFileSync(r.f.sessionB, quoted);
		(r.f as { sessionB: string }).sessionB = quoted;
		const s = r.f.state;
		paneOfRig({ f: { state: s } } as Rig).agent_session.value = quoted;
		r.f.setState(s);
		await r.pi();
		const ack = await relaunch(r);
		assert.equal(ack.ok, false, JSON.stringify(ack));
		assert.match(ack.error.detail, /^unsafe_path: /);
		assert.equal(ack.error.command, `pi --session '${resolve(quoted)}'`);
		assert.deepEqual(typedKeys(r), []);
	});
});

test("pi relaunch race: a retry of the same requestId joins the run in flight; one stop, one start", async (t) => {
	const r = await rig(t, { pi: { termDelayMs: 400 } });
	await r.pi();
	const requestId = randomUUID();
	const [a, b] = await Promise.all([relaunch(r, { requestId }), relaunch(r, { requestId })]);
	assert.equal(a.ok, true, JSON.stringify(a.error));
	assert.deepEqual({ ...b, id: a.id, at: a.at }, a, "both acks carry the same result");
	assert.equal(r.starts().length, 1);
	assert.equal(r.log().filter((x) => x.ev === "term").length, 1);
});

test("pi relaunch race: one writer per Session across requestIds and agents; held sends reach the new Pi", async (t) => {
	const r = await rig(t, { pi: { termDelayMs: 600 } });
	const old = await r.pi();
	const second = Agent.start(r.f, { relaunchStopMs: 3000 });
	t.after(() => second.stop());
	await second.wait((x) => x.t === "agents" && x.agents.length > 0, "second agent");
	const first = relaunch(r);
	await until(() => locks(r).length > 0, "the lock");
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
	assert.equal(r.f.herdrCalls().filter((c) => c[1] === "prompt" || c[1] === "send-text").length, 0, "no keys");
});

test("pi relaunch race: a dead writer's lock is taken over at its step; a recorded pid is never signalled again", async (t) => {
	const dead = spawnSync(process.execPath, ["-e", "console.log(process.pid)"], { encoding: "utf8" });
	const deadPid = Number(dead.stdout.trim());
	const plant = (r: Rig, requestId: string, rec: Record<string, unknown>) => {
		mkdirSync(r.lockDir, { recursive: true });
		const name = createHash("sha256").update(resolve(r.f.sessionB)).digest("hex").slice(0, 32);
		writeFileSync(join(r.lockDir, `${name}.lock`), JSON.stringify({ requestId, session: resolve(r.f.sessionB), pane: PANE, name: PANE, writer: { pid: deadPid, nonce: "dead-writer", start: "x" }, oldNonce: "old", queued: [], size: 0, ...rec }));
	};
	await t.test("at stopping, the recorded pid is a live process of another start time: it is not signalled", async (t) => {
		const r = await rig(t);
		const requestId = randomUUID();
		// process.pid is this test runner: a wrong signal would end the test.
		plant(r, requestId, { state: "stopping", pid: process.pid, start: "Thu Jan  1 00:00:00 1970" });
		const ack = await relaunch(r, { requestId });
		assert.equal(ack.ok, true, JSON.stringify(ack.error));
		assert.equal(ack.evidence, "started");
		assert.equal(r.starts().length, 1);
	});
	await t.test("at stopped: the takeover starts Pi once", async (t) => {
		const r = await rig(t);
		const requestId = randomUUID();
		plant(r, requestId, { state: "stopped", pid: deadPid, returned: [], delivered: [] });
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
		plant(r, requestId, { state: "starting", pid: deadPid });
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
		const start = spawnSync("ps", ["-ww", "-o", "lstart=", "-p", String(process.pid)], { encoding: "utf8" }).stdout.trim();
		writeFileSync(join(r.lockDir, `${name}.lock`), JSON.stringify({ requestId: randomUUID(), session: resolve(r.f.sessionB), pane: PANE, state: "stopping", writer: { pid: process.pid, nonce: "live-writer", start } }));
		assert.equal((await relaunch(r)).error?.code, "relaunching");
		assert.equal((await r.agent.request({ t: "submit", id: 3, session: r.f.sessionB, pane: PANE, text: "x", deliverAs: "steer" })).error?.code, "relaunching");
		assert.equal(r.log().filter((x) => x.ev === "term").length, 0);
	});
});

test("pi host: thread.relaunch checks, relaunches, and marks the queue it stopped", async (t) => {
	const { f, hub, browser } = await setup(t, { agent: { relaunchStopMs: 3000, relaunchControlMs: 3000, shellReadyMs: 1000 } });
	const host = [...hub.links.values()].find((l) => l instanceof PiHost)!;
	const pi = installPi(t, f, { pi: { idle: false, queue: true } });
	await pi.pi();
	const threads = browser.sub("devbox", { kind: "threads" });
	await browser.until<any>(threads, (v) => v.threads["pi:sess-b"]?.control === true);
	const thread = browser.sub("devbox", { kind: "thread", threadId: "pi:sess-b" });
	// The Host relaunches only a Session it holds a copy of: its file names the Session for the new Pi.
	await browser.until<any>(thread, (v) => v?.entries?.length > 0);
	const sent: any = await browser.req("devbox", "thread.submit", { threadId: "pi:sess-b", content: "queued for later", whenBusy: "followUp" });
	assert.equal(sent.submission, "sub-1");
	const refusal = (args: unknown) => browser.req("devbox", "thread.relaunch", args).then(() => ({ code: "answered" }), (e: { code?: string; message: string }) => ({ code: e.code, message: e.message }));
	assert.deepEqual(await refusal({ threadId: "pi:sess-b", requestId: "nope" }), { code: "invalid", message: "requestId must be a UUID" });
	assert.deepEqual(await refusal({ threadId: "pi:sess-nope", requestId: randomUUID() }), { code: "not_found", message: "Unknown Session on this Host" });
	assert.deepEqual(await browser.req("devbox", "thread.relaunch", { threadId: "pi:sess-b", requestId: randomUUID(), check: true }),
		{ evidence: "checked", check: { activity: "working", queued: 1, editorEmpty: true, dropped: [], control: true } });
	assert.equal((await refusal({ threadId: "pi:sess-b", requestId: randomUUID() })).code, "busy");

	const run = browser.req("devbox", "thread.relaunch", { threadId: "pi:sess-b", requestId: randomUUID(), force: true });
	await browser.until<any>(threads, (v) => v.threads["pi:sess-b"]?.relaunching === true);
	const done: any = await run;
	assert.equal(done.evidence, "started");
	assert.equal(done.startedBy, "herdr");
	assert.equal(done.pane, PANE);
	assert.deepEqual([done.returned, done.delivered], [["sub-1"], []]);
	await browser.until<any>(threads, (v) => v.threads["pi:sess-b"] && !v.threads["pi:sess-b"].relaunching);
	// The new Pi's control lists no old submission: after more discovery passes, the item stays `stopped` with its text.
	await until(() => host.agentsFrames, "an agents frame");
	const to = host.agentsFrames + 3;
	await until(() => host.agentsFrames >= to, "three more agents frames");
	const view = await browser.until<any>(thread, (v) => v?.inbox?.items?.some((i: any) => i.id === "sub-1" && i.state === "stopped"));
	assert.equal(view.inbox.items.find((i: any) => i.id === "sub-1").content, "queued for later");

	// A refused start reaches the browser with its raw cause and the command the owner can type instead.
	const s = f.state;
	s.startError = "agent_pane_not_found";
	f.setState(s);
	const refused: any = await browser.req("devbox", "thread.relaunch", { threadId: "pi:sess-b", requestId: randomUUID(), force: true }).then(() => ({}), (e) => e);
	assert.equal(refused.code, "start_refused");
	assert.equal(refused.detail, "herdr_refused: agent_pane_not_found: fake start error");
	assert.equal(refused.command, `pi --session ${resolve(f.sessionB)}`);
});
