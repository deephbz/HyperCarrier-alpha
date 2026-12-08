// Fixtures for the Pi backend tests: a fake Herdr CLI, synthetic Pi Session files, and a fake control socket.
import { type ChildProcess, spawn } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { createServer, type Server } from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { agentModules } from "../src/pi/agent-modules.ts";
import { controlStamp, type Stamp } from "../src/shared/build.ts";
import { SCHEMA as CONTROL_PROTOCOL } from "@hypercarrier/pi-hc-control/endpoint";
import { cleanupTempHomes, deferTempHomeCleanupUntilFixturesStop, tempHome } from "./helpers.ts";
import { cleanupIsolatedHome } from "./isolate.ts";
import { after } from "node:test";
import { maintainHost } from "../src/arc/service/client.ts";
const arcStores = new Set<string>();
deferTempHomeCleanupUntilFixturesStop();
export async function stopFixture(f: { agentDir: string }): Promise<void> {
 const result = await maintainHost({ id: "synthetic", label: "Synthetic", kind: "pi-local", agentConfig: { agentDir: f.agentDir } }, { op: "stop", timeoutMs: 2000 });
 if (result.state !== "stopped") throw new Error(`Synthetic Arc service did not stop: ${JSON.stringify(result)}`);
 arcStores.delete(join(realpathSync(f.agentDir), "ampi-arc"));
}
after(async () => {
 for (const store of arcStores) await stopFixture({ agentDir: dirname(store) });
 cleanupTempHomes();
 cleanupIsolatedHome();
});

export const AGENT = fileURLToPath(new URL("../src/pi/remote-agent.cjs", import.meta.url));

/** A file that a running fake CLI or agent reads while a test writes it goes through fixture-files.cjs; a fake `require`s FIXTURE_FILES. */
export const FIXTURE_FILES = fileURLToPath(new URL("./fixture-files.cjs", import.meta.url));
export const { replaceFile, appendRecord, readRecords } = createRequire(import.meta.url)(FIXTURE_FILES) as {
	replaceFile(file: string, text: string): void;
	appendRecord(file: string, record: unknown): void;
	readRecords(file: string): any[];
};

// A fake `herdr` CLI: answers list/get from a state file and records every write call.
export const FAKE_HERDR = `#!${process.execPath}
const fs = require("fs");
const path = require("path");
const { replaceFile, appendRecord } = require(${JSON.stringify(FIXTURE_FILES)});
let argv = process.argv.slice(2);
if (argv[0] === "--version") {
  // FAKE_HERDR_SLOW_ONCE names a file: while it exists, the next probe removes it and answers after 4 s.
  const once = process.env.FAKE_HERDR_SLOW_ONCE;
  if (once && fs.existsSync(once)) { fs.rmSync(once); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 4000); }
  console.log("herdr 0.0.0-fake"); process.exit(0);
}
if (argv[0] === "--session") argv = argv.slice(2);
const state = JSON.parse(fs.readFileSync(process.env.FAKE_HERDR_STATE, "utf8"));
const save = () => replaceFile(process.env.FAKE_HERDR_STATE, JSON.stringify(state));
const log = () => appendRecord(process.env.FAKE_HERDR_LOG, argv);
const reply = (result) => console.log(JSON.stringify({ result }));
const refuse = (code, message) => { console.log(JSON.stringify({ error: { code, message } })); process.exit(1); };
const opt = (name) => { const i = argv.indexOf(name); return i < 0 ? undefined : argv[i + 1]; };
const paneOf = (id) => state.agents.find((x) => x.pane_id === id);
const paneView = (p) => ({ pane_id: p.pane_id, workspace_id: p.workspace_id, tab_id: p.tab_id });
const next = () => (state.seq = (state.seq || 0) + 1);
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; } };
const piLive = (p) => !!(p.pi && alive(p.pi.pid));
const [a, b, c] = argv;
const KEY_NAMES = ["alt+enter", "esc", "enter"];
if (a === "session" && b === "list") { if (state.sessionDelayMs) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, state.sessionDelayMs); console.log(JSON.stringify({ sessions: [{ name: "default", running: true }] })); }
else if (a === "workspace" && b === "list") reply({ workspaces: state.workspaces });
else if (a === "tab" && b === "list") reply({ tabs: state.tabs });
else if (a === "agent" && b === "list") { if (state.listError) refuse("fake_list_error", "fake list error"); reply({ agents: state.agents }); }
else if (a === "agent" && b === "get") {
  const agent = paneOf(c);
  if (!agent) { console.error("pane not found"); process.exit(1); }
  reply({ agent });
} else if (a === "agent" && (b === "prompt" || b === "send-keys" || b === "read")) {
  if (b !== "read") log();
  // Real Herdr accepts key names only; literal text goes through \`pane send-text\`.
  const bad = b === "send-keys" && argv.slice(3).find((k) => !KEY_NAMES.includes(k));
  if (bad) refuse("invalid_key", "unsupported key " + bad);
  // Like Pi 1.1, a started agent writes its Session file with the first message.
  const p = b === "prompt" && paneOf(c);
  if (p && p.startSession) {
    const id = p.startSession, file = path.join(state.sessionsDir, id + ".jsonl"), now = new Date().toISOString();
    fs.writeFileSync(file, JSON.stringify({ type: "session", version: 3, id, timestamp: now, cwd: p.cwd }) + "\\n"
      + JSON.stringify({ type: "message", id: "m1", parentId: null, timestamp: now, message: { role: "user", content: [{ type: "text", text: argv[3] }], timestamp: Date.now() } }) + "\\n");
    delete p.startSession;
    p.agent_session = { kind: "path", agent: "pi", value: file };
    save();
  }
  // \`screen\`: what a pane shows; the agent reads it before it types. A pane with none set shows Pi's empty editor.
  // Herdr 0.9.5 prints \`agent read\` as plain text, one line per row.
  if (b === "read") process.stdout.write(paneOf(c)?.screen ?? ["─".repeat(40), "", "─".repeat(40), "~/work", ""].join("\\n"));
  else reply({ text: "" });
} else if (a === "pane" && b === "send-text") {
  log();
  const p = paneOf(c);
  if (!p) refuse("pane_not_found", "no pane " + c);
  // \`line\`: a shell's input line, split at the cursor. Text lands at the cursor.
  if (p.line || !piLive(p)) { (p.line || (p.line = { left: "", right: "" })).left += argv[3]; save(); }
  reply({ text: "" });
} else if (a === "pane" && b === "send-keys") {
  log();
  const p = paneOf(c);
  if (!p) refuse("pane_not_found", "no pane " + c);
  const line = p.line || (p.line = { left: "", right: "" });
  for (const k of argv.slice(3)) {
    // zsh kill-whole-line: ctrl+u empties the line on both sides of the cursor. \`viKeymap\`: zsh's viins ctrl+u
    // (vi-kill-line) kills only text typed since insert mode began, which is none after the owner re-entered it.
    if (k === "ctrl+u") { if (!state.viKeymap) { line.left = ""; line.right = ""; } }
    else if (k === "backspace") line.left = line.left.slice(0, -1);
    else if (k === "enter") {
      // The shell runs the line (\`ran\` keeps it). \`pi --session <file>\` starts a fake Pi, which Herdr then detects (no name).
      const cmd = (line.left + line.right).trim(), m = /^pi --session (\\S+)$/.exec(cmd);
      (p.ran || (p.ran = [])).push(line.left + line.right);
      p.line = { left: "", right: "" };
      if (m && state.piBin) {
        const child = require("child_process").spawn(process.execPath, [state.piBin, "--session", m[1]], { detached: true, stdio: "ignore", env: { ...process.env, FAKE_PI: JSON.stringify(state.piOpts || {}) } });
        child.unref();
        Object.assign(p, { pi: { pid: child.pid }, agent: "pi", agent_status: "idle", agent_session: { kind: "path", agent: "pi", value: m[1] } });
        delete p.name;
        // \`typedUndetected\`: Herdr's detection never sees the typed Pi.
        if (state.typedUndetected) { delete p.agent; delete p.agent_status; delete p.agent_session; }
      }
    } else refuse("invalid_key", "unsupported key " + k);
  }
  save();
  // Herdr 0.9.5 prints nothing when it sent the keys.
} else if (a === "pane" && b === "read") {
  // A pane shows Pi while Pi runs, then the shell's prompt and input line; \`recent-unwrapped\` joins wrapped rows.
  // \`suggest\`: a history entry that zsh-autosuggestions draws after typed text it starts with. \`typeAfterExit\`: the
  // owner types \`text\` into the shell \`delayMs\` after the first read that showed the prompt.
  const p = paneOf(c);
  if (!p) refuse("pane_not_found", "no pane " + c);
  if (piLive(p)) { process.stdout.write(" pi  ~/work\\n\\n idle  esc to interrupt\\n"); process.exit(0); }
  // Only a pane with \`typeAfterExit\` saves state on a read: a read's save could undo a concurrent \`agent start\`.
  if (p.typeAfterExit && !p.exitSeenAt) { p.exitSeenAt = Date.now(); save(); }
  if (p.typeAfterExit && Date.now() - p.exitSeenAt >= p.typeAfterExit.delayMs) {
    (p.line || (p.line = { left: "", right: "" })).left += p.typeAfterExit.text;
    delete p.typeAfterExit;
    save();
  }
  const line = p.line || { left: "", right: "" };
  const shown = line.left + line.right, grey = p.suggest && line.left && !line.right && p.suggest.startsWith(line.left) ? p.suggest.slice(line.left.length) : "";
  process.stdout.write("~/work\\n\\u276f " + shown + grey + "\\n\\n");
} else if (a === "agent" && b === "rename") {
  log();
  const p = paneOf(c);
  if (!p) refuse("agent_not_found", "no agent " + c);
  if (state.renameError) refuse(state.renameError, "fake rename error");
  p.name = argv[3];
  save();
  reply({ agent: { name: p.name, pane_id: p.pane_id } });
} else if (a === "pane" && b === "get") {
  const p = paneOf(c);
  if (!p) refuse("pane_not_found", "no pane " + c);
  reply({ pane: paneView(p) });
} else if (a === "pane" && b === "process-info") {
  // A pane's \`pi\` is a live process the test or \`agent start\` made; without one, the shell is the foreground.
  const p = paneOf(opt("--pane"));
  if (!p) refuse("pane_not_found", "no pane");
  const pi = p.pi && alive(p.pi.pid) ? p.pi : null, shell = p.noShell && pi ? pi.pid : state.shellPid;
  // \`shellHelpers\`: processes in the shell's process group (zsh-histdb's sqlite3). \`shellArgv0\` and
  // \`foregroundGroup\` change the shell's name and the terminal's foreground process group.
  const helpers = pi ? [] : (state.shellHelpers || []).map((h) => ({ argv0: h.argv0, cwd: p.cwd, name: h.argv0, pid: h.pid }));
  reply({ process_info: { pane_id: p.pane_id, shell_pid: shell, foreground_process_group_id: pi ? pi.pid : state.foregroundGroup ?? shell,
    // Herdr on Linux reports no argv0: \`linuxProcs\` gives that shape.
    foreground_processes: (state.linuxProcs
      ? (pi ? [{ argv: ["pi"], cmdline: "pi", cwd: p.cwd, name: "pi", pid: pi.pid }] : [{ argv: ["zsh"], cmdline: "zsh", cwd: p.cwd, name: "zsh", pid: shell }])
      : (pi ? [{ argv0: "pi", cwd: p.cwd, name: "node", pid: pi.pid }] : [{ argv0: state.shellArgv0 ?? "-zsh", cwd: p.cwd, name: "zsh", pid: shell }, ...helpers])) } });
} else if (a === "pane" && b === "list") {
  reply({ panes: state.agents.filter((p) => p.workspace_id === opt("--workspace")).map(paneView) });
} else if (a === "pane" && b === "split") {
  log();
  if (state.splitDelayMs) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, state.splitDelayMs);
  Object.assign(state, JSON.parse(fs.readFileSync(process.env.FAKE_HERDR_STATE, "utf8")));
  const beside = paneOf(opt("--pane"));
  if (!beside) refuse("pane_not_found", "no pane");
  const pane_id = beside.workspace_id + ":n" + next();
  state.agents.push({ pane_id, workspace_id: beside.workspace_id, tab_id: beside.tab_id, cwd: opt("--cwd"), agent_status: "unknown", agent_session: { kind: "none" } });
  save();
  reply({ pane: { pane_id, workspace_id: beside.workspace_id, tab_id: beside.tab_id } });
} else if (a === "workspace" && b === "create") {
  log();
  const n = next(), workspace_id = "wn" + n, tab_id = workspace_id + ":t1", pane_id = workspace_id + ":p1";
  state.workspaces.push({ workspace_id, label: opt("--label") });
  state.tabs.push({ tab_id, workspace_id, label: "1" });
  state.agents.push({ pane_id, workspace_id, tab_id, cwd: opt("--cwd"), agent_status: "unknown", agent_session: { kind: "none" } });
  save();
  reply({ workspace: { workspace_id }, tab: { tab_id }, root_pane: { pane_id } });
} else if (a === "pane" && b === "rename") {
  log();
  const p = paneOf(c);
  if (!p) refuse("pane_not_found", "no pane");
  p.label = argv[3];
  save();
  reply({ pane: paneView(p) });
} else if (a === "pane" && b === "close") {
  log();
  if (!paneOf(c)) refuse("pane_not_found", "no pane");
  state.agents = state.agents.filter((p) => p.pane_id !== c);
  save();
  // The pane is gone before Herdr replies: a discovery pass can report it first.
  if (state.closeDelayMs) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, state.closeDelayMs);
  reply({ closed: c });
} else if (a === "agent" && b === "start") {
  log();
  const p = paneOf(opt("--pane"));
  if (!p) refuse("pane_not_found", "no pane");
  if (state.startError) refuse(state.startError, state.startErrorMessage || "fake start error");
  // Herdr checks the name first: until its detection releases the stopped agent, the pane still holds its name.
  if (state.nameHeldCalls > 0) { state.nameHeldCalls--; save(); refuse("agent_name_taken", "agent name " + c + " is already used; candidates: terminal_id=t1 pane_id=" + p.pane_id + " workspace_id=" + p.workspace_id + " tab_id=t cwd=/work status=Idle"); }
  // Herdr starts an agent only where the shell is the sole foreground process: a shell helper keeps the pane busy.
  const piAlive = p.pi && (() => { try { process.kill(p.pi.pid, 0); return true; } catch { return false; } })();
  if (!piAlive && (state.shellHelpers || []).length) refuse("agent_pane_busy", "agent target pane " + p.pane_id + " is not an available shell");
  // A new pane whose shell is still starting: Herdr refuses and runs nothing.
  // \`startBusyDelayMs\` makes each busy reply slow, as a loaded Herdr answers.
  if (state.startBusyCalls > 0) { state.startBusyCalls--; save(); if (state.startBusyDelayMs) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, state.startBusyDelayMs); refuse("agent_pane_busy", "agent target pane is not an available shell"); }
  if (state.startDelayMs) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, state.startDelayMs);
  const rest = argv.slice(argv.indexOf("--") + 1);
  const at = (flag) => (rest.includes(flag) ? rest[rest.indexOf(flag) + 1] : undefined);
  // --session <path> resumes an existing file; --session-id <id> starts a Session that has no file until a message.
  const resume = at("--session");
  // With \`piBin\`, a started agent is a live fake Pi: a detached process that outlives this CLI call.
  if (state.piBin) {
    const child = require("child_process").spawn(process.execPath, [state.piBin, ...rest], { detached: true, stdio: "ignore", env: { ...process.env, FAKE_PI: JSON.stringify(state.piOpts || {}) } });
    child.unref();
    p.pi = { pid: child.pid };
  }
  Object.assign(p, { name: c, terminal_title_stripped: "pi", agent_status: "idle", focused: false, agent: "pi",
    agent_session: resume ? { kind: "path", agent: "pi", value: resume } : { kind: "none" }, ...(resume ? {} : { startSession: at("--session-id") }) });
  save();
  reply({ type: "agent_started", agent: { name: c, pane_id: p.pane_id, terminal_id: "t" + p.pane_id, agent: "pi", interactive_ready: true } });
} else { console.error("unknown " + argv.join(" ")); process.exit(2); }
`;

export type Frame = Record<string, any>;

export interface Fixture {
	dir: string;
	agentDir: string;
	sessionA: string;
	sessionB: string;
	state: any;
	setState(next: any): void;
	herdrCalls(): string[][];
}

export function fixture(): Fixture {
	const dir = tempHome();
	const agentDir = join(dir, "agent");
	const sessions = join(agentDir, "sessions", "--work--");
	mkdirSync(sessions, { recursive: true });
 arcStores.add(join(realpathSync(agentDir), "ampi-arc"));
 // Non-Arc fixtures never schedule model work; teardown stops their service.
 writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ ampi_arc: { auto: false } }));
	const sessionA = join(sessions, "a.jsonl");
	const sessionB = join(sessions, "b.jsonl");
	writeFileSync(sessionA, `${JSON.stringify({ type: "session", id: "sess-a", cwd: "/work" })}\n`);
	writeFileSync(sessionB, `${JSON.stringify({ type: "session", id: "sess-b", cwd: "/work" })}\n`);
	const bin = join(dir, "herdr");
	writeFileSync(bin, FAKE_HERDR);
	chmodSync(bin, 0o755);
	const agent = (pane: string, ws: string, tab: string, session: string, status = "idle") => ({
		pane_id: pane, workspace_id: ws, tab_id: tab, name: pane, terminal_title_stripped: `pi ${pane}`, cwd: "/work",
		agent_status: status, focused: false, agent: "pi", agent_session: { kind: "path", agent: "pi", value: session },
	});
	const f: Fixture = {
		dir,
		agentDir,
		sessionA,
		sessionB,
		get state() {
			return JSON.parse(readFileSync(join(dir, "state.json"), "utf8"));
		},
		setState(next) {
			replaceFile(join(dir, "state.json"), JSON.stringify(next));
		},
		herdrCalls() {
			return readRecords(join(dir, "calls.jsonl"));
		},
	};
	// Herdr order is deliberately not sorted: w2 before w1, p2 before p1.
	f.setState({
		sessionsDir: sessions,
		workspaces: [{ workspace_id: "w2", label: "beta" }, { workspace_id: "w1", label: "alpha" }],
		tabs: [{ tab_id: "w1:tA", label: "main" }, { tab_id: "w1:tB", label: "spare" }, { tab_id: "w2:tC", workspace_id: "w2", label: "other" }],
		agents: [
			agent("w1:p2", "w1", "w1:tA", sessionA, "working"),
			agent("w1:p1", "w1", "w1:tA", sessionB),
			{ pane_id: "w2:p3", workspace_id: "w2", tab_id: "w2:tC", agent_status: "idle", agent_session: { kind: "none" } },
		],
	});
	return f;
}

export class Agent {
	frames: Frame[] = [];
	#waiters = new Set<() => void>();
	readonly child: ChildProcess;
	constructor(child: ChildProcess) {
		this.child = child;
		let buf = "";
		child.stdout!.setEncoding("utf8");
		child.stdout!.on("data", (d: string) => {
			buf += d;
			let i: number;
			while ((i = buf.indexOf("\n")) >= 0) {
				this.frames.push(JSON.parse(buf.slice(0, i)));
				buf = buf.slice(i + 1);
			}
			for (const w of this.#waiters) w();
		});
	}
	static start(f: Fixture, extra: Record<string, unknown> = {}): Agent {
		const cfg = { ...agentModules(), agentDir: f.agentDir, pollMs: 30, discoverMs: 150, teams: false, controlStatusMs: 300, controlProtocol: CONTROL_PROTOCOL, ...extra };
		const child = spawn(process.execPath, [AGENT], {
			stdio: ["pipe", "pipe", "inherit"],
			env: {
				...process.env, HOME: f.dir, HERDR_BIN: join(f.dir, "herdr"), HCM_CFG: Buffer.from(JSON.stringify(cfg)).toString("base64"),
				FAKE_HERDR_STATE: join(f.dir, "state.json"), FAKE_HERDR_LOG: join(f.dir, "calls.jsonl"),
			},
		});
		return new Agent(child);
	}
	send(msg: Frame) {
		this.child.stdin!.write(`${JSON.stringify(msg)}\n`);
	}
	/** Resolves with the first frame (at or after `from`) that matches. */
	wait(pred: (f: Frame) => boolean, what: string, from = 0, ms = 5000): Promise<Frame> {
		return new Promise((resolve, reject) => {
			const check = () => {
				const hit = this.frames.slice(from).find(pred);
				if (hit) { this.#waiters.delete(check); clearTimeout(timer); resolve(hit); }
			};
			const timer = setTimeout(() => { this.#waiters.delete(check); reject(new Error(`timed out waiting for ${what}`)); }, ms);
			this.#waiters.add(check);
			check();
		});
	}
	async request(msg: Frame): Promise<Frame> {
		const from = this.frames.length;
		this.send(msg);
		return this.wait((f) => f.t === "ack" && f.id === msg.id, `ack ${msg.id}`, from, 8000);
	}
	stop() {
		this.child.kill();
	}
}

// A tiny hc-control server (contract section 1) plus its descriptor.
// With `queue`, it tracks submissions as pi-hc-control does: submit queues one, abort returns all to the editor.
// `stamp` is the build its status reports; default the one the hub expects (build.ts controlStamp).
// `schema` is the protocol its descriptor names; default pi-hc-control's (endpoint.ts SCHEMA). `unknownOps` it
// answers with unknown_op, as a control that lacks them does.
export async function control(f: Fixture, session: string, opts: { nonce?: string; descriptorNonce?: string; idle?: boolean; queue?: boolean; commands?: boolean; trackPending?: boolean; settleOnAbort?: boolean; stamp?: Stamp | null; schema?: string; unknownOps?: string[] } = {}) {
	const stamp = opts.stamp === undefined ? controlStamp() : opts.stamp;
	const dir = join(f.agentDir, "hc-control");
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	const nonce = opts.nonce ?? "n-live";
	const sessionId = session.endsWith("a.jsonl") ? "sess-a" : "sess-b";
	const socket = join(dir, `${sessionId}.sock`);
	const requests: Frame[] = [];
	const submissions: { submission: string; deliverAs: string; state: string; at: number; text: string }[] = [];
	let idle = opts.idle ?? false;
	// Mirrors pi-hc-control/src/control.ts abort(): it waits for isIdle before replying; status() reports it.
	const settleAfterAbort = () => {
		if (!opts.settleOnAbort) return;
		idle = true;
		const state = f.state;
		for (const agent of state.agents) if (agent.agent_session?.value === session) agent.agent_status = "idle";
		f.setState(state);
	};
	const server: Server = createServer((c) => {
		let buf = "";
		c.setEncoding("utf8");
		// Like the real endpoint (pi-hc-control endpoint.ts): a client that closes with a reply unread resets the socket.
		c.on("error", () => {});
		c.on("data", (d: string) => {
			buf += d;
			let i: number;
			while ((i = buf.indexOf("\n")) >= 0) {
				const req = JSON.parse(buf.slice(0, i));
				buf = buf.slice(i + 1);
				requests.push(req);
				const reply =
					opts.unknownOps?.includes(req.op) ? { id: req.id, ok: false, error: { code: "unknown_op", message: "op must be status, submit, abort, commands, or command." } }
					: req.op === "status" ? { id: req.id, ok: true, value: { sessionId, sessionFile: session, nonce, idle, compacting: false, pending: opts.trackPending ? { steer: submissions.filter(s => s.state === "queued" && s.deliverAs === "steer").length, followUp: submissions.filter(s => s.state === "queued" && s.deliverAs === "followUp").length } : { steer: 0, followUp: 1 }, ...(opts.queue ? { submissions } : {}), stamp } }
					: req.op === "commands" && opts.commands ? { id: req.id, ok: true, value: { commands: [{ name: "model", source: "builtin", supported: true }, { name: "reload", source: "builtin", supported: false }, { name: "review", source: "extension", supported: true }], models: [{ ref: "p/m2" }], model: "p/m1", thinkingLevels: ["off"], thinking: "off" } }
					: req.op === "command" && opts.commands && req.name === "model" && req.args === "m2" ? { id: req.id, ok: true, disposition: "handled", notice: "Model: p/m2", effect: { model: "p/m2" } }
					: req.op === "command" && opts.commands && req.name === "model" ? { id: req.id, ok: false, error: { code: "bad_args", message: "ambiguous", matches: ["p/x", "q/x"] } }
					: req.op === "submit" && opts.queue ? (() => {
						const record = { submission: `sub-${submissions.length + 1}`, deliverAs: req.deliverAs, state: "queued", at: Date.now(), text: req.text };
						submissions.push(record);
						return { id: req.id, ok: true, evidence: "admitted", submission: record.submission };
					})()
					: req.op === "submit" ? { id: req.id, ok: true, evidence: "admitted", entryId: "e-42" }
					: req.op === "abort" && opts.queue ? (() => {
						const queued = submissions.filter((r) => r.state === "queued");
						for (const r of queued) r.state = "returned";
						settleAfterAbort();
						return { id: req.id, ok: true, evidence: "aborted", submissions: queued };
					})()
					: req.op === "abort" ? (() => { settleAfterAbort(); return { id: req.id, ok: true, evidence: "aborted" }; })()
					: { id: req.id, ok: false, error: { code: "bad_op", message: "?" } };
				c.write(`${JSON.stringify(reply)}\n`);
			}
		});
	});
	await new Promise<void>((resolve) => server.listen(socket, resolve));
	// Like the real endpoint (pi-hc-control endpoint.ts), the descriptor appears whole: the agent may scan meanwhile.
	replaceFile(join(dir, `${sessionId}.json`), JSON.stringify({
		schema: opts.schema ?? CONTROL_PROTOCOL, sessionId, sessionFile: session, pid: process.pid, nonce: opts.descriptorNonce ?? nonce, startedAt: Date.now(), version: "test",
	}));
	return { requests, submissions, close: () => server.close() };
}
