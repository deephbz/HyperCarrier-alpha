// Fixtures for the Pi backend tests: a fake terminal carrier (fake-carrier.cjs), synthetic Pi Session files, and a fake control socket.
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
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
/**
 * Stops the synthetic Arc service of each store that a test may have started, and returns the stores it stopped.
 * Every start creates its store directory before it launches anything (`manage` "ensure"), so a missing directory
 * proves that no service ran: it costs no stop process. Each store is its own service, so the stops run together;
 * all of them settle before the caller removes the temp homes.
 */
export async function stopArcServices(stores: Iterable<string>, stop = (store: string) => stopFixture({ agentDir: dirname(store) })): Promise<string[]> {
 const started = [...stores].filter(store => existsSync(store));
 const failed = (await Promise.allSettled(started.map(stop))).flatMap(result => result.status === "rejected" ? [result.reason] : []);
 if (failed.length) throw new AggregateError(failed, `${failed.length} synthetic Arc service(s) did not stop`);
 return started;
}
after(async () => {
 await stopArcServices(arcStores);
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

/** The fake terminal carrier the agent loads (cfg.carrierModule); its state is `state.json`, its write log `calls.jsonl`. */
export const FAKE_CARRIER = fileURLToPath(new URL("./fake-carrier.cjs", import.meta.url));
/** The env and agent config that point an agent at a fixture's fake carrier. */
export const carrierEnv = (dir: string) => ({ FAKE_CARRIER_STATE: join(dir, "state.json"), FAKE_CARRIER_LOG: join(dir, "calls.jsonl") });
export const carrierConfig = { carrierModule: FAKE_CARRIER };
/** The start line the Host agent types for a fixture: its agent dir is not the login default, so the line names it. */
export const piStart = (f: { agentDir: string }, args: string) => `PI_CODING_AGENT_DIR=${f.agentDir} pi ${args}`;

export type Frame = Record<string, any>;

export interface Fixture {
	dir: string;
	agentDir: string;
	sessionA: string;
	sessionB: string;
	state: any;
	setState(next: any): void;
	/** The fake carrier's write calls: [method, target, ...args]. */
	carrierCalls(): any[][];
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
	const agent = (pane: string, ws: string, tab: string, session: string, status = "idle") => ({
		pane_id: pane, workspace_id: ws, tab_id: tab, label: pane, cwd: "/work",
		agent_status: status, agent: "pi", agent_session: { kind: "path", agent: "pi", value: session },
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
		carrierCalls() {
			return readRecords(join(dir, "calls.jsonl"));
		},
	};
	// Carrier order is deliberately not sorted: w2 before w1, p2 before p1.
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
		const cfg = { ...agentModules(), ...carrierConfig, agentDir: f.agentDir, pollMs: 30, discoverMs: 150, teams: false, controlStatusMs: 300, controlProtocol: CONTROL_PROTOCOL, ...extra };
		const child = spawn(process.execPath, [AGENT], {
			stdio: ["pipe", "pipe", "inherit"],
			env: {
				...process.env, HOME: f.dir, HCM_CFG: Buffer.from(JSON.stringify(cfg)).toString("base64"), ...carrierEnv(f.dir),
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
