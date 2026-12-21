import "./bound.ts";
// The relaunch scenarios (pi-relaunch-scenarios.ts) in a simulated process table on a virtual clock (proc-sim.ts).
// Purpose: the fast-lane proof of the agent's relaunch: the same remote-agent.cjs, fake carrier and fake Pi scripts as
// pi-relaunch.test.ts, with no real process and no real wait. Scope: what the agent asks of the operating system
// (processes, signals, ps, lsof, Unix sockets, timers); the real-process run stays in the exhaustive lane.
import { realpathSync } from "node:fs";
import type { TestContext } from "node:test";
import { agentModules } from "../src/pi/agent-modules.ts";
import { SCHEMA as CONTROL_PROTOCOL } from "@hypercarrier/pi-hc-control/endpoint";
import { AGENT, carrierConfig, carrierEnv, type Fixture, fixture, type Frame } from "./pi-fixtures.ts";
import { type AgentLike, type Fd, relaunchScenarios, type World } from "./pi-relaunch-scenarios.ts";
import { lstart, Sim, type SimProc } from "./proc-sim.ts";

/** The hub's side of a simulated agent: frames parsed from its stdout, waits on the virtual clock. */
class SimAgent implements AgentLike {
	readonly frames: Frame[] = [];
	readonly #waiters = new Set<() => void>();
	readonly sim: Sim;
	readonly p: SimProc;
	constructor(sim: Sim, p: SimProc) {
		this.sim = sim;
		this.p = p;
		let buf = "";
		p.onStdout = (d) => {
			buf += d;
			let i: number;
			while ((i = buf.indexOf("\n")) >= 0) {
				this.frames.push(JSON.parse(buf.slice(0, i)));
				buf = buf.slice(i + 1);
			}
			for (const w of this.#waiters) w();
		};
	}
	wait(pred: (f: Frame) => boolean, what: string, from = 0, ms = 5000): Promise<Frame> {
		const sim = this.sim;
		return sim.run(new Promise<Frame>((resolve, reject) => {
			const check = () => {
				const hit = this.frames.slice(from).find(pred);
				if (hit) { this.#waiters.delete(check); sim.clear(deadline); resolve(hit); }
			};
			const deadline = sim.timer(sim.self, () => { this.#waiters.delete(check); reject(new Error(`timed out waiting for ${what}`)); }, ms, [], false);
			this.#waiters.add(check);
			check();
		}));
	}
	request(msg: Frame): Promise<Frame> {
		const from = this.frames.length;
		const p = this.p;
		this.sim.defer(p, () => p.stdin.emit("data", `${JSON.stringify(msg)}\n`));
		return this.wait((f) => f.t === "ack" && f.id === msg.id, `ack ${msg.id}`, from, 8000);
	}
	stop() {
		this.sim.exit(this.p, null, "SIGTERM");
	}
}

/** One simulation per test: every process in it is gone when the test ends; a script crash fails the test. */
function simWorld(t: TestContext): World {
	const sim = new Sim();
	t.after(() => {
		if (sim.crashes.length) throw new Error(`a simulated script crashed: ${sim.crashes.map((c) => `pid ${c.pid}: ${(c.error as Error)?.stack ?? c.error}`).join("\n")}`);
	});
	const fdName = (fd: Fd) => (fd === "ignore" ? "/dev/null" : fd === "pipe" ? "" : realpathSync(fd.path));
	return {
		// The simulated agent gets no Arc bundle, so no Arc service can start: skip its teardown stop.
		fixture,
		agent(f: Fixture, extra: Record<string, unknown>) {
			const cfg = { ...agentModules(), ...carrierConfig, agentDir: f.agentDir, pollMs: 30, discoverMs: 150, teams: false, controlStatusMs: 300, controlProtocol: CONTROL_PROTOCOL, ...extra };
			const p = sim.spawn(sim.self, process.execPath, [AGENT], {
				...process.env, HOME: f.dir, HCM_CFG: Buffer.from(JSON.stringify(cfg)).toString("base64"), ...carrierEnv(f.dir),
			});
			return new SimAgent(sim, p);
		},
		spawnNode: (file, args, env) => sim.spawn(sim.self, process.execPath, [file, ...args], env).pid,
		alive: (pid) => sim.alive(pid),
		kill: (pid) => { const p = sim.procs.get(pid); if (p) sim.exit(p, null, "SIGKILL"); },
		selfPid: sim.self.pid,
		signals: (pid) => sim.procs.get(pid)?.signals,
		lstart: (pid) => lstart(sim.procs.get(pid)!.start),
		psArgs: (pid) => { const p = sim.procs.get(pid); return p?.alive ? p.title ?? p.argv.join(" ") : ""; },
		deadPid() {
			const p = sim.proc([process.execPath, "-e", "0"], {});
			sim.exit(p, 0, null);
			return p.pid;
		},
		sleeper: (fds) => sim.proc([process.execPath, "-e", "setInterval(() => {}, 1 << 30)"], {}, fds.map(fdName)).pid,
		now: () => sim.now,
		until<T>(_f: Fixture, get: () => T | undefined | false, what: string, ms = 5000): Promise<T> {
			return sim.run(new Promise<T>((resolve, reject) => {
				const end = sim.now + ms;
				const tick = () => {
					const v = get();
					if (v) return resolve(v);
					if (sim.now > end) return reject(new Error(`timed out waiting for ${what}`));
					sim.timer(sim.self, tick, 5, [], false);
				};
				tick();
			}));
		},
	};
}

relaunchScenarios(simWorld, "sim: ");
