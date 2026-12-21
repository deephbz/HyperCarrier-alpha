// A simulated process table on one virtual clock, for tests whose subject is a Node script that drives other processes.
// Purpose: run the same script files a real-process test runs (remote-agent.cjs, the fake carrier it loads, a fake Pi)
// inside the test process, with the operating system replaced at the module boundary, so a test waits for no real time.
// Scope: what remote-agent.cjs and the Pi test fakes use: spawn, execFile, execFileSync, signals, `ps` and `lsof`,
// Unix-socket servers and connections, timers, Date and stdio. The file system stays real (a test's temp home).
// Anything else a script reaches for on `process`, `child_process` or `net` throws, so a new dependency of the script
// fails loudly here instead of running unsimulated.
//
// The seam: each script runs as `vm.compileFunction(source, PARAMS)` in this context. Its CommonJS `require` returns
// simulated `child_process`, `net`, `os` and an `fs` whose writes to fd 1 and 2 go to the process's stdio; its
// `process`, timers, `Date` and `performance` are parameters that shadow the globals. No production code changes.
//
// The clock: `run(promise)` drives the simulation until the promise settles. It runs queued callbacks one per
// macrotask, so the microtasks each one starts drain before the next, as in Node; when nothing is queued it advances
// virtual time to the next timer. Order is deterministic: callbacks run first-in first-out, timers by time, then by
// creation. Known gap: a script's dynamic `import()` runs on the real loader, outside the clock.
import { EventEmitter } from "node:events";
import * as realFs from "node:fs";
import { createRequire } from "node:module";
import * as realOs from "node:os";
import { dirname } from "node:path";
import vm from "node:vm";

/** Thrown by a simulated `process.exit` to end the script's synchronous run; the simulation catches it. */
export class SimExit extends Error {}

type Fn = (...args: any[]) => unknown;
interface Timer { id: number; at: number; seq: number; fn: Fn; args: unknown[]; every: number; owner: SimProc; ref: boolean; live: boolean }
interface Queued { owner: SimProc; fn: () => void }
export interface ExecResult { code: number | null; signal: string | null; stdout: string; stderr: string }

const PARAMS = ["exports", "require", "module", "__filename", "__dirname", "process", "console", "setTimeout", "clearTimeout", "setInterval", "clearInterval", "setImmediate", "clearImmediate", "Date", "performance", "Atomics"];
const compiled = new Map<string, Fn>();
function compile(source: string, filename: string): Fn {
	const key = `${filename}\0${source}`;
	let fn = compiled.get(key);
	if (!fn) {
		fn = vm.compileFunction(source.replace(/^#!.*/, ""), PARAMS, { filename, importModuleDynamically: vm.constants.USE_MAIN_CONTEXT_DEFAULT_LOADER }) as Fn;
		compiled.set(key, fn);
	}
	return fn;
}
const realImmediate = () => new Promise<void>((resolve) => setImmediate(resolve));
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** `ps -o lstart=` as macOS prints it: one-second resolution, so two processes started in one second look alike. */
export function lstart(ms: number): string {
	const d = new Date(ms), two = (n: number) => String(n).padStart(2, "0");
	return `${DAYS[d.getDay()]} ${MONTHS[d.getMonth()]} ${String(d.getDate()).padStart(2, " ")} ${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())} ${d.getFullYear()}`;
}
const errnoError = (code: string, syscall: string, message = `${syscall} ${code}`) => Object.assign(new Error(message), { code, syscall });
/** A plain object that throws on any property it does not define: a script's new dependency fails here, loudly. */
function strict<T extends object>(what: string, target: T): T {
	return new Proxy(target, {
		get(t, k, r) {
			if (typeof k === "symbol" || k in t || k === "then" || k === "toJSON") return Reflect.get(t, k, r);
			throw new Error(`proc-sim: ${what} has no ${String(k)}; add it to test/proc-sim.ts`);
		},
	});
}

export interface SimOptions {
	/** Virtual time at the start, in ms since the epoch (default: the real time now). */
	start?: number;
	/** Virtual ms from an exec or spawn to its script's first line (default 2): calls interleave as real ones do. */
	execMs?: number;
	/** Virtual ms from `kill` to the signal's delivery (default 1). */
	signalMs?: number;
}

/** One simulated process: a script run in this context, a builtin command, or a stand-in with descriptors only. */
export class SimProc {
	readonly events = new EventEmitter();
	readonly stdin = new EventEmitter();
	alive = true;
	exitCode: number | null = null;
	exitSignal: string | null = null;
	/** Signals delivered, in order (signal 0 probes are not recorded). */
	readonly signals: string[] = [];
	handles = 0;
	stdout = "";
	stderr = "";
	onStdout?: (text: string) => void;
	readonly onExit: (() => void)[] = [];
	readonly servers = new Set<SimServer>();
	readonly sockets = new Set<SimSocket>();
	readonly sim: Sim;
	readonly pid: number;
	readonly argv: string[];
	readonly env: Record<string, string | undefined>;
	readonly start: number;
	readonly fds: (string | null)[];
	readonly script: boolean;
	/** The title the script set (`process.title = …`); `ps -o args` shows it alone, as on a real Host. */
	title?: string;
	/** The local CommonJS modules this process has required, by file: each runs once per process. */
	readonly modules = new Map<string, { exports: unknown }>();
	constructor(sim: Sim, pid: number, argv: string[], env: Record<string, string | undefined>, start: number, fds: (string | null)[], script: boolean) {
		this.sim = sim; this.pid = pid; this.argv = argv; this.env = env; this.start = start; this.fds = fds; this.script = script;
	}
	write(fd: number, text: string) {
		if (!this.alive) return;
		if (fd === 1) { this.stdout += text; this.onStdout?.(text); } else this.stderr += text;
	}
}

export class SimServer extends EventEmitter {
	path: string | null = null;
	readonly owner: SimProc;
	readonly onConnection: (s: SimSocket) => void;
	constructor(owner: SimProc, onConnection: (s: SimSocket) => void) { super(); this.owner = owner; this.onConnection = onConnection; }
	listen(path: string, cb?: () => void) {
		const sim = this.owner.sim, held = sim.servers.get(path);
		// As on a real Unix socket: a path that exists is in use; listen makes the file, close removes it, a crash leaves it.
		if ((held && held.owner.alive) || realFs.existsSync(path)) { sim.defer(this.owner, () => this.emit("error", errnoError("EADDRINUSE", "listen"))); return this; }
		realFs.writeFileSync(path, "");
		this.path = path;
		sim.servers.set(path, this);
		this.owner.servers.add(this);
		this.owner.handles++;
		if (cb) sim.defer(this.owner, () => { this.emit("listening"); cb(); });
		return this;
	}
	close(cb?: () => void) {
		if (this.path !== null) realFs.rmSync(this.path, { force: true });
		this.unlisten();
		if (cb) this.owner.sim.defer(this.owner, cb);
		return this;
	}
	unlisten() {
		if (this.path === null) return;
		if (this.owner.sim.servers.get(this.path) === this) this.owner.sim.servers.delete(this.path);
		this.path = null;
		this.owner.servers.delete(this);
		this.owner.handles--;
	}
}

export class SimSocket extends EventEmitter {
	peer: SimSocket | null = null;
	encoding: BufferEncoding | null = null;
	destroyed = false;
	readonly owner: SimProc;
	constructor(owner: SimProc) {
		super();
		this.owner = owner;
		owner.sockets.add(this);
		owner.handles++;
	}
	setEncoding(e: BufferEncoding) { this.encoding = e; return this; }
	write(data: string | Uint8Array, cb?: () => void) {
		if (this.destroyed) return false;
		const text = typeof data === "string" ? data : Buffer.from(data).toString("utf8"), peer = this.peer;
		if (peer) this.owner.sim.defer(peer.owner, () => { if (!peer.destroyed) peer.emit("data", peer.encoding ? text : Buffer.from(text)); });
		if (cb) this.owner.sim.defer(this.owner, cb);
		return true;
	}
	end(data?: string) { if (data !== undefined) this.write(data); this.destroy(); return this; }
	destroy() {
		if (this.destroyed) return this;
		this.destroyed = true;
		this.owner.sockets.delete(this);
		this.owner.handles--;
		const sim = this.owner.sim, peer = this.peer;
		sim.defer(this.owner, () => this.emit("close", false));
		if (peer && !peer.destroyed) sim.defer(peer.owner, () => { if (!peer.destroyed) { peer.emit("end"); peer.destroy(); } });
		return this;
	}
	setTimeout() { return this; }
	unref() { return this; }
	ref() { return this; }
}

/** What a simulated script sees as its process: the given process's identity, stdio, signals and exit. */
function processOf(sim: Sim, p: SimProc) {
	const on = (ev: string, fn: Fn) => { p.events.on(ev, fn); return api; };
	const api = strict("process", {
		pid: p.pid, ppid: 1, argv: p.argv, argv0: "node", execPath: process.execPath, execArgv: [] as string[], env: p.env, platform: "darwin" as const,
		arch: process.arch, version: process.version, versions: process.versions, release: process.release, get title() { return p.title ?? "node"; }, set title(v: string) { p.title = String(v); }, exitCode: undefined as number | undefined,
		exit(code = 0) { sim.exit(p, code, null); if (sim.current === p) throw new SimExit(); },
		kill: (pid: number, sig: string | number = "SIGTERM") => sim.kill(pid, sig),
		on, addListener: on, once: (ev: string, fn: Fn) => { p.events.once(ev, fn); return api; },
		off: (ev: string, fn: Fn) => { p.events.off(ev, fn); return api; }, removeListener: (ev: string, fn: Fn) => { p.events.off(ev, fn); return api; },
		listenerCount: (ev: string) => p.events.listenerCount(ev), emitWarning: () => {},
		stdin: Object.assign(p.stdin, { setEncoding: () => p.stdin, resume: () => p.stdin, pause: () => p.stdin, isTTY: false }),
		stdout: { write: (s: string | Uint8Array) => (p.write(1, typeof s === "string" ? s : Buffer.from(s).toString()), true), isTTY: false },
		stderr: { write: (s: string | Uint8Array) => (p.write(2, typeof s === "string" ? s : Buffer.from(s).toString()), true), isTTY: false },
		cwd: () => process.cwd(), nextTick: (fn: Fn, ...args: unknown[]) => process.nextTick(() => sim.invoke(p, () => fn(...args))),
		hrtime: Object.assign(() => [Math.floor((sim.now - sim.origin) / 1000), ((sim.now - sim.origin) % 1000) * 1e6], { bigint: () => BigInt(sim.now - sim.origin) * 1_000_000n }),
		uptime: () => (sim.now - p.start) / 1000, memoryUsage: () => process.memoryUsage(), umask: () => process.umask(),
	});
	return api;
}

/** A Date whose clock is the simulation's. */
function dateOf(sim: Sim): DateConstructor {
	class SimDate extends Date {
		constructor(...args: unknown[]) {
			if (args.length === 0) super(sim.now);
			else super(...(args as [string]));
		}
		static now() { return sim.now; }
	}
	return SimDate as DateConstructor;
}

export class Sim {
	now: number;
	readonly origin: number;
	readonly procs = new Map<number, SimProc>();
	readonly servers = new Map<string, SimServer>();
	/** The process a synchronous run belongs to, while one runs. */
	current: SimProc | null = null;
	/** Uncaught errors in simulated scripts, as Node would print them before the process dies. */
	readonly crashes: { pid: number; error: unknown }[] = [];
	/** The test's own process: test-side timers belong to it; it never exits. */
	readonly self: SimProc;
	readonly Date: DateConstructor;
	readonly execMs: number;
	readonly signalMs: number;
	#timers: Timer[] = [];
	#queue: Queued[] = [];
	#seq = 0;
	#nextPid = 70000;
	#waiters = new Set<(e: Error) => void>();
	#driving = false;
	steps = 0;

	constructor(opts: SimOptions = {}) {
		this.now = this.origin = opts.start ?? Date.now();
		this.execMs = opts.execMs ?? 2;
		this.signalMs = opts.signalMs ?? 1;
		this.Date = dateOf(this);
		this.self = this.proc([process.execPath, "test"], { ...process.env }, ["/dev/null", "/dev/null", "/dev/null"], false);
	}

	/** A new live process with no code: a stand-in that holds descriptors (`fds[n]` names fd n) until it is killed. */
	proc(argv: string[], env: Record<string, string | undefined>, fds: (string | null)[] = ["/dev/null", "/dev/null", "/dev/null"], script = false): SimProc {
		const p = new SimProc(this, this.#nextPid++, argv, env, this.now, fds, script);
		this.procs.set(p.pid, p);
		return p;
	}

	// ---- clock and scheduler ----
	defer(owner: SimProc, fn: () => void) { this.#queue.push({ owner, fn }); }
	timer(owner: SimProc, fn: Fn, ms: unknown, args: unknown[], every: boolean) {
		let delay = Number(ms);
		if (!(delay >= 1 && delay <= 2 ** 31 - 1)) delay = 1;
		const t: Timer = { id: ++this.#seq, at: this.now + delay, seq: this.#seq, fn, args, every: every ? delay : 0, owner, ref: true, live: owner.alive };
		if (!t.live) return this.#handle(t);
		owner.handles++;
		this.#timers.push(t);
		return this.#handle(t);
	}
	#handle(t: Timer) {
		const h = {
			ref: () => { if (t.live && !t.ref) { t.ref = true; t.owner.handles++; } return h; },
			unref: () => { if (t.live && t.ref) { t.ref = false; t.owner.handles--; } return h; },
			hasRef: () => t.ref,
			refresh: () => { t.at = this.now + (t.every || 1); return h; },
			[Symbol.toPrimitive]: () => t.id,
			timer: t,
		};
		return h;
	}
	clear(h: unknown) {
		const t = typeof h === "object" && h && "timer" in h ? (h as { timer: Timer }).timer : this.#timers.find((x) => x.id === h);
		if (!t || !t.live) return;
		this.#cancel(t);
	}
	#cancel(t: Timer) {
		t.live = false;
		if (t.ref) t.owner.handles--;
		const i = this.#timers.indexOf(t);
		if (i >= 0) this.#timers.splice(i, 1);
	}
	#nextTimer(): Timer | undefined {
		let best: Timer | undefined;
		for (const t of this.#timers) if (!best || t.at < best.at || (t.at === best.at && t.seq < best.seq)) best = t;
		return best;
	}
	/** Run `fn` as process `p` would: an uncaught error kills it as Node does, SimExit ends the run quietly. */
	invoke(p: SimProc, fn: () => unknown) {
		if (!p.alive) return;
		const prev = this.current;
		this.current = p;
		try { fn(); } catch (e) {
			if (!(e instanceof SimExit)) {
				if (p === this.self) { for (const w of this.#waiters) w(e instanceof Error ? e : new Error(String(e))); }
				else { this.crashes.push({ pid: p.pid, error: e }); p.write(2, `${e instanceof Error ? e.stack : String(e)}\n`); this.exit(p, 1, null); }
			}
		} finally { this.current = prev; }
		if (p.script && p.alive && p.handles <= 0) this.defer(p, () => { if (p.alive && p.handles <= 0) this.exit(p, 0, null); });
	}

	/** Drive the simulation until `promise` settles. Concurrent calls share one driver. */
	run<T>(promise: Promise<T>): Promise<T> {
		return new Promise<T>((resolve, reject) => {
			const fail = (e: Error) => { this.#waiters.delete(fail); reject(e); };
			this.#waiters.add(fail);
			promise.then((v) => { this.#waiters.delete(fail); resolve(v); }, (e) => { this.#waiters.delete(fail); reject(e); });
			this.#drive();
		});
	}
	/** Run a launched process's start now, synchronously, as `execFileSync` needs: its script or builtin runs at once. */
	runNow(p: SimProc) {
		const t = this.#timers.find((x) => x.owner === p);
		if (!t) return;
		this.#cancel(t);
		this.invoke(p, () => t.fn(...t.args));
	}
	#drive() {
		if (this.#driving) return;
		this.#driving = true;
		void this.#loop().finally(() => {
			this.#driving = false;
			if (this.#waiters.size) this.#drive();
		});
	}
	async #loop() {
		while (this.#waiters.size) {
			await realImmediate();
			if (++this.steps > 5_000_000) { this.#failAll("proc-sim: more than 5,000,000 steps; a loop never settles"); return; }
			const q = this.#queue.shift();
			if (q) { this.invoke(q.owner, q.fn); continue; }
			if (!this.#waiters.size) return;
			const t = this.#nextTimer();
			if (!t) { this.#failAll("proc-sim: nothing is scheduled, so the awaited event can never happen"); return; }
			if (t.at - this.origin > 24 * 3_600_000) { this.#failAll("proc-sim: virtual time passed one day; a wait never ends"); return; }
			this.now = Math.max(this.now, t.at);
			if (t.every) { t.at = this.now + t.every; t.seq = ++this.#seq; } else this.#cancel(t);
			this.invoke(t.owner, () => t.fn(...t.args));
		}
	}
	#failAll(message: string) { for (const w of [...this.#waiters]) w(new Error(message)); }

	// ---- processes ----
	exit(p: SimProc, code: number | null, signal: string | null) {
		if (!p.alive) return;
		p.alive = false;
		p.exitCode = code;
		p.exitSignal = signal;
		for (const t of [...this.#timers]) if (t.owner === p) this.#cancel(t);
		for (const s of [...p.servers]) s.unlisten();
		for (const s of [...p.sockets]) s.destroy();
		try { p.events.emit("exit", code); } catch {}
		for (const cb of p.onExit) this.defer(this.self, cb);
	}
	kill(pid: number, sig: string | number = "SIGTERM"): true {
		const p = this.procs.get(pid);
		if (!Number.isInteger(pid) || !p || !p.alive) throw errnoError("ESRCH", "kill", "kill ESRCH");
		if (sig === 0) return true;
		const name = typeof sig === "number" ? ({ 1: "SIGHUP", 2: "SIGINT", 9: "SIGKILL", 15: "SIGTERM" } as Record<number, string>)[sig] ?? `SIG${sig}` : sig;
		p.signals.push(name);
		this.timer(this.self, () => {
			if (!p.alive) return;
			if (name === "SIGKILL") return this.exit(p, null, name);
			if (p.events.listenerCount(name) > 0) return this.invoke(p, () => p.events.emit(name, name));
			if (["SIGTERM", "SIGINT", "SIGHUP"].includes(name)) this.exit(p, null, name);
		}, this.signalMs, [], false);
		return true;
	}
	alive(pid: number) { return !!this.procs.get(pid)?.alive; }

	/** Start `file args` as `parent` would: a Node script (a `#!…node` file, or `node <script>`), `ps`, `lsof`. */
	spawn(parent: SimProc, file: string, args: string[], env: Record<string, string | undefined>, opts: { delay?: number; fds?: (string | null)[] } = {}): SimProc {
		const builtin = BUILTINS[file];
		if (builtin) {
			const p = this.proc([file, ...args], env, opts.fds, false);
			this.timer(p, () => { const r = builtin(this, args); p.write(1, r.stdout); this.exit(p, r.code, null); }, opts.delay ?? this.execMs, [], false);
			return p;
		}
		let script = file, argv = [file, ...args], code: string | null = null;
		if (file === process.execPath || file === "node") {
			if (args[0] === "-e") { code = args[1]; script = "[eval]"; argv = [process.execPath, ...args.slice(2)]; }
			else { script = args[0]; argv = [process.execPath, ...args]; }
		} else {
			let head = "";
			try { head = realFs.readFileSync(file, "utf8").split("\n", 1)[0]; } catch { throw errnoError("ENOENT", `spawn ${file}`); }
			if (!/^#!.*node/.test(head)) throw new Error(`proc-sim: ${file} is no Node script; only Node scripts, ps and lsof run here`);
			argv = [process.execPath, file, ...args];
		}
		const p = this.proc(argv, env, opts.fds, true);
		this.timer(p, () => this.#runScript(p, script, code), opts.delay ?? this.execMs, [], false);
		return p;
	}
	#runScript(p: SimProc, file: string, code: string | null) {
		const source = code ?? realFs.readFileSync(file, "utf8");
		this.invoke(p, () => this.#evaluate(p, file, source, code === null ? file : `${process.cwd()}/[eval]`, { exports: {} }));
	}
	/** A local CommonJS file that a simulated script requires (a test fake, a seam module): it runs once per process, simulated. */
	module(p: SimProc, file: string): unknown {
		let module = p.modules.get(file);
		if (!module) {
			module = { exports: {} };
			p.modules.set(file, module);
			this.#evaluate(p, file, realFs.readFileSync(file, "utf8"), file, module);
		}
		return module.exports;
	}
	/** Runs `source` as a CommonJS module of process `p`, with its require, process, timers, Date and stdio simulated. */
	#evaluate(p: SimProc, file: string, source: string, requireFrom: string, module: { exports: unknown }) {
		const fn = compile(source, file);
		const timers = {
			setTimeout: (f: Fn, ms?: number, ...a: unknown[]) => this.timer(p, f, ms, a, false),
			setInterval: (f: Fn, ms?: number, ...a: unknown[]) => this.timer(p, f, ms, a, true),
			clearTimeout: (h: unknown) => this.clear(h), clearInterval: (h: unknown) => this.clear(h),
			setImmediate: (f: Fn, ...a: unknown[]) => this.timer(p, f, 0, a, false), clearImmediate: (h: unknown) => this.clear(h),
		};
		const out = (fd: number) => (...a: unknown[]) => p.write(fd, `${a.map((x) => (typeof x === "string" ? x : JSON.stringify(x))).join(" ")}\n`);
		const consoleApi = { log: out(1), info: out(1), error: out(2), warn: out(2) };
		const performance = { timeOrigin: this.origin, now: () => this.now - this.origin };
		const atomics = { ...Atomics, wait: () => { throw new Error("proc-sim: Atomics.wait would block every simulated process; model the delay with a timer"); } };
		const req = requireFor(this, p, requireFrom);
		fn.call(module.exports, module.exports, req, module, file, dirname(file), processOf(this, p), consoleApi,
			timers.setTimeout, timers.clearTimeout, timers.setInterval, timers.clearInterval, timers.setImmediate, timers.clearImmediate,
			this.Date, performance, atomics);
	}
}

// ---- builtin commands: what remote-agent.cjs asks of ps and lsof ----
const BUILTINS: Record<string, (sim: Sim, args: string[]) => { code: number; stdout: string }> = {
	ps(sim, args) {
		const field = String(args[args.indexOf("-o") + 1] ?? "").replace(/=$/, ""), p = sim.procs.get(Number(args[args.indexOf("-p") + 1]));
		if (!p?.alive) return { code: 1, stdout: "" };
		if (field === "lstart") return { code: 0, stdout: `${lstart(p.start)}\n` };
		if (field === "args") return { code: 0, stdout: `${p.title ?? p.argv.join(" ")}\n` };
		throw new Error(`proc-sim: ps -o ${field} is not simulated`);
	},
	lsof(sim, args) {
		const p = sim.procs.get(Number(args[args.indexOf("-p") + 1]));
		if (!p?.alive) return { code: 1, stdout: "" };
		// A null entry is no descriptor; an empty name is one lsof names nothing (a pipe may have none).
		return { code: 0, stdout: [`p${p.pid}`, "fcwd", "n/", ...p.fds.flatMap((name, fd) => (name === null ? [] : [`f${fd}`, ...(name ? [`n${name}`] : [])]))].join("\n") + "\n" };
	},
};

/**
 * The `require` of a simulated script: the simulated modules by name; a local CommonJS file (a path, outside
 * node_modules) inside the simulation, so a fake the script loads (cfg.carrierModule) is simulated too; any other
 * module from the real loader.
 */
function requireFor(sim: Sim, p: SimProc, file: string) {
	const real = createRequire(file);
	const fsSim = Object.assign(Object.create(realFs) as typeof realFs, {
		write(fd: number, buf: Uint8Array | string, ...rest: unknown[]) {
			const cb = rest.at(-1) as Fn;
			if (fd !== 1 && fd !== 2) return (realFs.write as Fn)(fd, buf, ...rest);
			const text = typeof buf === "string" ? buf : Buffer.from(buf).toString("utf8");
			p.write(fd, text);
			sim.defer(p, () => cb(null, typeof buf === "string" ? Buffer.byteLength(buf) : buf.length, buf));
		},
		writeSync(fd: number, buf: Uint8Array | string, ...rest: unknown[]) {
			if (fd !== 1 && fd !== 2) return (realFs.writeSync as Fn)(fd, buf, ...rest);
			p.write(fd, typeof buf === "string" ? buf : Buffer.from(buf).toString("utf8"));
			return typeof buf === "string" ? Buffer.byteLength(buf) : buf.length;
		},
	});
	const childOf = (c: SimProc) => strict("ChildProcess", {
		pid: c.pid, stdin: null, stdout: null, stderr: null,
		unref() { return this; }, ref() { return this; },
		on(ev: string, fn: Fn) { if (ev === "exit" || ev === "close") c.onExit.push(() => fn(c.exitCode, c.exitSignal)); return this; },
		kill: (sig: string = "SIGTERM") => { try { return sim.kill(c.pid, sig); } catch { return false; } },
	});
	const cp = strict("child_process", {
		spawn(file: string, args: string[] = [], opts: { env?: Record<string, string | undefined> } = {}) {
			return childOf(sim.spawn(p, file, args, opts.env ?? p.env));
		},
		execFile(file: string, ...rest: unknown[]) {
			const cb = (typeof rest.at(-1) === "function" ? rest.pop() : () => {}) as Fn;
			const args = (Array.isArray(rest[0]) ? rest.shift() : []) as string[];
			const opts = (rest[0] ?? {}) as { env?: Record<string, string | undefined>; timeout?: number };
			let c: SimProc;
			try { c = sim.spawn(p, file, args, opts.env ?? p.env); } catch (e) { sim.defer(p, () => cb(e, "", "")); return strict("ChildProcess", { pid: undefined }); }
			let killed = false;
			const deadline = opts.timeout ? sim.timer(p, () => { if (c.alive) { killed = true; sim.kill(c.pid, "SIGTERM"); } }, opts.timeout, [], false) : null;
			c.onExit.push(() => {
				if (deadline) sim.clear(deadline);
				const failed = c.exitCode !== 0;
				const err = failed ? Object.assign(new Error(`Command failed: ${file} ${args.join(" ")}\n${c.stderr}`), { code: c.exitCode, killed, signal: c.exitSignal, cmd: `${file} ${args.join(" ")}` }) : null;
				sim.invoke(p, () => cb(err, c.stdout, c.stderr));
			});
			return childOf(c);
		},
		execFileSync(file: string, args: string[] = [], opts: { env?: Record<string, string | undefined>; encoding?: string } = {}) {
			const c = sim.spawn(p, file, args, opts.env ?? p.env, { delay: 1 });
			// A synchronous exec runs the script now; one that is still alive afterwards cannot be simulated.
			sim.runNow(c);
			if (c.alive) throw new Error(`proc-sim: execFileSync ${file} did not exit synchronously`);
			if (c.exitCode !== 0) throw Object.assign(new Error(`Command failed: ${file}`), { status: c.exitCode, stdout: c.stdout, stderr: c.stderr });
			return opts.encoding ? c.stdout : Buffer.from(c.stdout);
		},
	});
	const net = strict("net", {
		createServer(a?: unknown, b?: unknown) { return new SimServer(p, (typeof a === "function" ? a : b) as (s: SimSocket) => void); },
		createConnection: (path: string) => connect(sim, p, path),
		connect: (path: string) => connect(sim, p, path),
	});
	const os = Object.assign(Object.create(realOs) as typeof realOs, { homedir: () => p.env.HOME ?? realOs.homedir() });
	const mods: Record<string, unknown> = { fs: fsSim, "node:fs": fsSim, child_process: cp, "node:child_process": cp, net, "node:net": net, os, "node:os": os };
	const local = (name: string) => {
		if (!/^\.{0,2}\//.test(name)) return null;
		const resolved = real.resolve(name);
		return /\.c?js$/.test(resolved) && !resolved.includes("/node_modules/") ? resolved : null;
	};
	return Object.assign((name: string) => {
		if (name in mods) return mods[name];
		const file = local(name);
		return file ? sim.module(p, file) : real(name);
	}, { resolve: real.resolve, cache: real.cache });
}

function connect(sim: Sim, p: SimProc, path: string) {
	const client = new SimSocket(p);
	sim.defer(p, () => {
		const server = sim.servers.get(path);
		if (!server || !server.owner.alive) {
			const code = realFs.existsSync(path) ? "ECONNREFUSED" : "ENOENT";
			client.emit("error", errnoError(code, "connect", `connect ${code} ${path}`));
			client.destroy();
			return;
		}
		const peer = new SimSocket(server.owner);
		client.peer = peer;
		peer.peer = client;
		sim.invoke(server.owner, () => server.onConnection(peer));
		client.emit("connect");
	});
	return client;
}
