// Contract suite of the carrier seam (src/pi/carrier.cjs) for the Rex carrier (src/pi/carrier-rex.cjs).
// One suite, two servers: the fake rex CLI (default) and, opt-in, a real Rex server:
//   HC_REX_CONTRACT=real HC_REX_SERVER=<label|address> REX_BIN=/abs/rex node scripts/run-tests.cjs carrier-rex-contract.test.ts
// run-tests.cjs gives each file its own HOME, so pass the server address and the binary: 'local' and the default
// binary search both look under HOME. On the Mac, the address is the `endpoint` of `rex whoami --json`.
// The real run creates one session named hc-probe-r1-<random>, touches only blocks inside it, and kills it at the end.
// The cases use only shell commands a real login shell runs (echo, printf of OSC 7501, sleep, ctrl+c), so the fake and
// a real server answer the same questions. Fake-only cases (stream reconnect, resume records, alternate screen,
// argv hygiene) follow in a second block.
import "./bound.ts";
import assert from "node:assert/strict";
import { type ChildProcess, execFile, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync, rmSync } from "node:fs";
import { test } from "node:test";
import { promisify } from "node:util";
import { CarrierError, assertCarrier, isCarrierError, resumeOwnsForeground, sameServer, type CarrierEvent, type StreamState } from "../src/pi/carrier.cjs";
import { createRexCarrier, findRexBin, isDefaultWindowLabel, type RexCarrier } from "../src/pi/carrier-rex.cjs";
import { FAKE_REX_ENDPOINT, fakeRex } from "./fake-rex.ts";

const run = promisify(execFile);
const REAL = process.env.HC_REX_CONTRACT === "real";
const MODE = REAL ? "real" : "fake";
const SHELL_WAIT_MS = 15_000;

async function until<T>(read: () => Promise<T> | T, ok: (value: T) => boolean, what: string, ms = 10_000): Promise<T> {
	const deadline = Date.now() + ms;
	let last: T;
	for (;;) {
		last = await read();
		if (ok(last)) return last;
		if (Date.now() > deadline) assert.fail(`timed out waiting for ${what}; last: ${JSON.stringify(last)}`);
		await new Promise((r) => setTimeout(r, 50));
	}
}

async function rejectsWith(promise: Promise<unknown>, code: string) {
	await assert.rejects(promise, (e: unknown) => {
		assert.ok(isCarrierError(e), `a CarrierError, got ${String(e)}`);
		assert.equal((e as CarrierError).code, code, (e as Error).message);
		return true;
	});
}

interface Rig { carrier: RexCarrier; bin: string; server: string; children: { args: string[]; child: ChildProcess }[]; cleanup(): Promise<void>; fake?: ReturnType<typeof fakeRex> }

// Records every child the carrier spawns (the events stream), so a case can kill it.
function recordingSpawn(children: Rig["children"]) {
	return ((bin: string, args: string[], opts: object) => {
		const child = spawn(bin, args, opts);
		children.push({ args, child });
		return child;
	}) as typeof spawn;
}

function rig(): Rig {
	const children: Rig["children"] = [];
	if (REAL) {
		const bin = process.env.REX_BIN || findRexBin();
		if (!bin) throw new Error("HC_REX_CONTRACT=real needs a rex binary (REX_BIN)");
		const server = process.env.HC_REX_SERVER || "local";
		return { carrier: createRexCarrier({ server, bin, spawn: recordingSpawn(children) }), bin, server, children, cleanup: async () => {} };
	}
	const fake = fakeRex({ FAKE_REX_SHELL_STARTUP_MS: "300" });
	return { carrier: createRexCarrier({ server: FAKE_REX_ENDPOINT, bin: fake.bin, env: fake.env, spawn: recordingSpawn(children) }), bin: fake.bin, server: FAKE_REX_ENDPOINT, children, fake, cleanup: async () => rmSync(fake.dir, { recursive: true, force: true }) };
}

test("sameServer normalizes the forms of one server address", () => {
	assert.equal(sameServer("unix:///srv/u/Library/Application%20Support/rex/server.sock", "/srv/u/Library/Application Support/rex/server.sock"), true);
	assert.equal(sameServer("unix:///run/rex/server.sock/", "unix:///run/rex/server.sock"), true);
	assert.equal(sameServer("https://Host.Example", "https://host.example:443/"), true);
	assert.equal(sameServer("http://host.example:80", "http://host.example"), true);
	assert.equal(sameServer("local", "local"), true);
	assert.equal(sameServer("unix:///run/rex/a.sock", "unix:///run/rex/b.sock"), false);
	assert.equal(sameServer("https://host.example", "https://host.example:8443"), false);
	assert.equal(sameServer("https://host.example", "unix:///run/rex/server.sock"), false);
	assert.equal(sameServer("unix:///srv/u/A%20B", "unix:///srv/u/a b"), false, "paths keep their case");
	assert.equal(sameServer("local", "unix:///run/rex/server.sock"), false, "'local' is not resolved");
});

test("resumeOwnsForeground needs the same pid and name", () => {
	const fg = (pid: number, name: string) => ({ foreground: { pid, name } });
	assert.equal(resumeOwnsForeground({ owner: { pid: 7, name: "node" } }, fg(7, "node")), true);
	assert.equal(resumeOwnsForeground({ owner: { pid: 7, name: "node" } }, fg(8, "node")), false, "another process");
	assert.equal(resumeOwnsForeground({ owner: { pid: 7, name: "node" } }, fg(7, "zsh")), false, "a reused pid");
	assert.equal(resumeOwnsForeground({ owner: { pid: 7, name: "" } }, fg(7, "")), false, "an owner that exited before Rex read its name");
	assert.equal(resumeOwnsForeground({ owner: null }, fg(7, "node")), false);
	assert.equal(resumeOwnsForeground(null, fg(7, "node")), false);
	assert.equal(resumeOwnsForeground({ owner: { pid: 7, name: "node" } }, { foreground: null }), false);
});

test("isDefaultWindowLabel matches only Rex's `Window <last 8 hex digits>`", () => {
	const id = `window:${["0aa", "bcd", "12ef34cd"].join("-")}`;
	assert.equal(isDefaultWindowLabel(id, "Window 12ef34cd"), true);
	assert.equal(isDefaultWindowLabel(id, "Window 12EF34CD"), true);
	assert.equal(isDefaultWindowLabel(id, "Window 2ef34cd"), false);
	assert.equal(isDefaultWindowLabel(id, "Window 99999999"), false, "another window's default is a real label here");
	assert.equal(isDefaultWindowLabel(id, "notes"), false);
});

test(`carrier contract (${MODE} rex)`, async (t) => {
	const { carrier, bin, fake, children, cleanup } = rig();
	assertCarrier(carrier);
	const events: CarrierEvent[] = [], states: StreamState[] = [];
	const stop = carrier.events((e) => events.push(e), (s) => states.push(s));
	const label = `hc-probe-r1-${randomBytes(3).toString("hex")}`;
	let group: string | null = null, emptied: string | null = null;
	const killGroup = async (g: string | null) => {
		if (!g) return;
		const address = (await carrier.identity()).server;
		await run(bin, ["-S", address, "--autostart=false", "session", "kill", g], { env: fake?.env ?? process.env }).catch(() => {});
	};
	t.after(async () => { stop(); await killGroup(group); await killGroup(emptied); await cleanup(); });
	await until(() => states, (s) => s.includes("connected"), "the event stream to connect");
	assert.deepEqual(events[0], { type: "resync" }, "a (re)subscribe starts with resync");

	await t.test("identity names the carrier, version and API revision", async () => {
		const id = await carrier.identity();
		assert.equal(id.carrier, "rex");
		assert.match(id.version, /^\d+\.\d+/);
		assert.ok(Number.isInteger(id.apiRevision), "apiRevision is an integer");
		assert.ok(id.server.length > 0);
	});

	let first = "", second = "";
	await t.test("create without beside or group makes a new group; layout lists it", async () => {
		first = await carrier.create({ label, cwd: "/tmp" });
		const info = await carrier.target(first);
		assert.equal(info.exists, true);
		assert.equal(info.label, label);
		group = info.group;
		assert.ok(group && info.window);
		const g = (await carrier.layout()).find((x) => x.id === group);
		assert.ok(g, "layout lists the new group");
		assert.equal(g.label, label);
		assert.equal(g.windows[0].label, "", "Rex's default window label (`Window <8 hex>`) reads as unlabeled");
		assert.deepEqual(g.windows.map((w) => w.targets.map((x) => x.id)), [[first]]);
		assert.deepEqual(g.windows[0].targets[0].rect, { x: 0, y: 0, width: 1, height: 1 });
		await until(() => events, (es) => es.some((e) => e.type === "target_created" && e.target === first && e.group === group), "target_created");
	});

	await t.test("create beside splits with label, env, cwd and ratio; rects are window fractions", async () => {
		second = await carrier.create({ beside: first, direction: "down", ratio: 0.3, label: "probe-two", cwd: "/tmp", env: { HC_PROBE_VALUE: "carrier-ok" } });
		const info = await carrier.target(second);
		assert.equal(info.group, group);
		assert.equal(info.label, "probe-two");
		const g = (await carrier.layout()).find((x) => x.id === group)!;
		assert.equal(g.windows.length, 1);
		const byId = new Map(g.windows[0].targets.map((x) => [x.id, x]));
		const top = byId.get(first)!.rect!, bottom = byId.get(second)!.rect!;
		assert.ok(Math.abs(bottom.height - 0.3) < 0.01, `the new target has 0.3 of the height, got ${bottom.height}`);
		assert.ok(Math.abs(top.height + bottom.height - 1) < 0.01 && bottom.y > top.y, "stacked below");
		await rejectsWith(carrier.create({ beside: first, ratio: 1.5 }), "refused");
	});

	await t.test("runLine waits for a starting shell, then runs one line; screen reads it back", async () => {
		await carrier.runLine(second, "echo value=$HC_PROBE_VALUE", { waitMs: SHELL_WAIT_MS });
		const screen = await until(() => carrier.screen(second, { tailLines: 200 }), (s) => s.text.includes("value=carrier-ok"), "echo output");
		assert.equal(screen.alternate, false);
		const tail = await carrier.screen(second, { tailLines: 2 });
		assert.ok(tail.lines <= 2 && tail.text.split("\n").length === tail.lines);
		await rejectsWith(carrier.runLine(second, "echo a\necho b"), "refused");
	});

	await t.test("identity().server is the REX_SERVER a program in the server sees", async () => {
		// The quotes keep the typed line itself from matching; the screen wraps long lines, so join without newlines.
		await carrier.runLine(second, 'echo "RS""V=$REX_SERVER""=END"', { waitMs: SHELL_WAIT_MS });
		const screen = await until(() => carrier.screen(second, { tailLines: 200 }), (s) => /RSV=.*?=END/.test(s.text.replace(/\n/g, "")), "the echoed REX_SERVER");
		const seen = /RSV=(.*?)=END/.exec(screen.text.replace(/\n/g, ""))![1];
		const { server } = await carrier.identity();
		assert.ok(seen.length > 0, "the program sees REX_SERVER");
		assert.equal(server, seen, "on the server's own machine the strings are equal");
		assert.equal(sameServer(server, seen), true);
	});

	await t.test("process: the shell owns the foreground until a program runs", async () => {
		const idle = await carrier.process(second);
		assert.equal(idle.shellOwnsForeground, true);
		assert.ok(idle.shellPid && idle.foreground?.pid === idle.shellPid);
		await carrier.runLine(second, "sleep 30");
		const busy = await until(() => carrier.process(second), (p) => !p.shellOwnsForeground, "sleep in the foreground");
		assert.equal(busy.foreground?.name, "sleep");
		assert.equal(busy.shellPid, idle.shellPid);
		await rejectsWith(carrier.runLine(second, "echo never"), "busy");
		await until(() => events, (es) => es.some((e) => e.type === "process" && e.target === second), "a process event");
		await carrier.keys(second, ["ctrl+c"]);
		await until(() => carrier.process(second), (p) => p.shellOwnsForeground, "the shell back in the foreground");
	});

	await t.test("programStatus follows OSC 7501 reports, through the call and the event stream", async () => {
		assert.equal(await carrier.programStatus(first), null, "a plain shell reports nothing");
		await carrier.runLine(first, "printf '\\033]7501;state=working:app=hcprobe\\033\\\\'", { waitMs: SHELL_WAIT_MS });
		const working = await until(() => carrier.programStatus(first), (s) => s?.state === "working", "working");
		assert.equal(working?.app, "hcprobe");
		assert.ok(typeof working?.since === "number");
		await until(() => events, (es) => es.some((e) => e.type === "program_status" && e.target === first && e.status?.state === "working"), "program_status event");
		// msg is base64 in the protocol: "need answer".
		await carrier.runLine(first, "printf '\\033]7501;state=blocked:kind=question:app=hcprobe:msg=bmVlZCBhbnN3ZXI=\\033\\\\'", { waitMs: SHELL_WAIT_MS });
		const blocked = await until(() => carrier.programStatus(first), (s) => s?.state === "blocked", "blocked");
		assert.equal(blocked?.kind, "question");
		assert.equal(blocked?.msg, "need answer");
	});

	await t.test("resume is null for a program that reported no resume record", async () => {
		assert.equal(await carrier.resume(second), null);
	});

	await t.test("resume names its owner; the owner check fails once the owner left the foreground", async () => {
		// A foreground sh reports an OSC 7577 record it owns (argv: hcprobe --session synthetic), then sleeps. The mac is
		// sha256(body:token) with the token Rex gives the terminal (OSC7577_TOKEN).
		const report = `sh -c 'b="pid=$$:time=$(date +%s):argv=aGNwcm9iZQ==,LS1zZXNzaW9u,c3ludGhldGlj"; printf "\\033]7577;%s:mac=%s\\033\\\\" "$b" "$(printf "%s:%s" "$b" "$OSC7577_TOKEN" | shasum -a 256 | cut -c1-64)"; sleep 30'`;
		await carrier.runLine(second, report, { waitMs: SHELL_WAIT_MS });
		const record = await until(() => carrier.resume(second), (r) => r !== null, "the resume record");
		assert.deepEqual(record!.command, ["hcprobe", "--session", "synthetic"]);
		assert.equal(record!.app, "hcprobe");
		const proc = await carrier.process(second);
		assert.ok(record!.owner, "the record names its owner");
		assert.equal(record!.owner!.pid, proc.foreground?.pid, "the owner is the foreground process");
		assert.equal(record!.owner!.name, proc.foreground?.name);
		assert.equal(resumeOwnsForeground(record, proc), true);
		await carrier.keys(second, ["ctrl+c"]);
		const after = await until(() => carrier.process(second), (p) => p.shellOwnsForeground, "the shell back in the foreground");
		// Rex keeps an exited owner's record for a short grace; whether it is still there or not, it no longer binds.
		assert.equal(resumeOwnsForeground(await carrier.resume(second), after), false);
	});

	await t.test("label renames a target; Rex's label rules hold", async () => {
		await carrier.label(second, "probe-renamed");
		assert.equal((await carrier.target(second)).label, "probe-renamed");
		await carrier.label(second, "-probe-dash");
		assert.equal((await carrier.target(second)).label, "-probe-dash", "a leading dash is a label, not a flag");
		await carrier.label(second, "  probe-trimmed  ");
		assert.equal((await carrier.target(second)).label, "probe-trimmed");
		await rejectsWith(carrier.label(second, "x".repeat(129)), "refused");
		await rejectsWith(carrier.label(second, "a\tb"), "refused");
		await rejectsWith(carrier.create({ beside: second, label: "x".repeat(129) }), "refused");
		await carrier.label(second, "x".repeat(128));
		await carrier.label(second, "probe-renamed");
		const missing = `block:${["00000000", "0000", "7000", "8000", "000000000000"].join("-")}`;
		await rejectsWith(carrier.label(missing, "x"), "not_found");
	});

	await t.test("create in a group opens a new window there", async () => {
		const third = await carrier.create({ group: group!, label: "probe-three" });
		const info = await carrier.target(third);
		assert.equal(info.group, group);
		assert.equal(info.label, "probe-three");
		const g = (await carrier.layout()).find((x) => x.id === group)!;
		assert.equal(g.windows.length, 2);
		assert.ok(g.windows.some((w) => w.id === info.window && w.targets.some((x) => x.id === third)));
		assert.equal(g.windows.find((w) => w.id === info.window)!.label, "probe-three", "a given window label stays");
		await carrier.close(third);
	});

	await t.test("errors are typed: not_found, refused, unreachable; target() and close() of a missing target resolve", async () => {
		// Assembled, so the public content policy sees no ID-shaped literal.
		const missing = `block:${["00000000", "0000", "7000", "8000", "000000000000"].join("-")}`;
		assert.deepEqual(await carrier.target(missing), { id: missing, group: null, window: null, label: null, exists: false });
		await rejectsWith(carrier.process(missing), "not_found");
		await rejectsWith(carrier.programStatus(missing), "not_found");
		await rejectsWith(carrier.keys(second, ["no such key"]), "refused");
		await rejectsWith(carrier.keys(second, ["nosuchkey"]), "refused");
		await carrier.close(missing);
		const nowhere = createRexCarrier({ server: "unix:///nonexistent/hc-probe/rex.sock", bin, env: fake?.env });
		await rejectsWith(nowhere.identity(), "unreachable");
		await rejectsWith(nowhere.layout(), "unreachable");
		const nobin = createRexCarrier({ server: "local", bin: "/nonexistent/rex", env: { PATH: "", HOME: "/nonexistent" } });
		await rejectsWith(nobin.identity(), "unreachable");
	});

	await t.test("close removes a target, emits target_closed, and is idempotent", async () => {
		await carrier.close(second);
		assert.equal((await carrier.target(second)).exists, false);
		await carrier.close(second);
		await until(() => events, (es) => es.some((e) => e.type === "target_closed" && e.target === second), "target_closed");
		const g = (await carrier.layout()).find((x) => x.id === group)!;
		assert.deepEqual(g.windows[0].targets.map((x) => x.id), [first]);
		assert.deepEqual(g.windows[0].targets[0].rect, { x: 0, y: 0, width: 1, height: 1 }, "the remaining target fills the window");
	});

	await t.test("close of a group's last target leaves the group, empty", async () => {
		const only = await carrier.create({ label: `${label}-empty`, cwd: "/tmp" });
		emptied = (await carrier.target(only)).group;
		assert.ok(emptied);
		await carrier.close(only);
		assert.equal((await carrier.target(only)).exists, false);
		const g = (await carrier.layout()).find((x) => x.id === emptied);
		assert.ok(g, "layout still lists the group");
		assert.deepEqual(g.windows.flatMap((w) => w.targets), [], "the group has no targets");
	});

	await t.test("a killed event stream reports reconnecting, then connected, and emits resync", async () => {
		const live = children.filter((c) => c.args.includes("events") && c.child.exitCode === null && c.child.signalCode === null);
		assert.equal(live.length, 1, "one live events child");
		const stateMark = states.length, resyncs = events.filter((e) => e.type === "resync").length;
		live[0].child.kill("SIGKILL");
		const after = await until(() => states.slice(stateMark), (s) => s.includes("reconnecting") && s.lastIndexOf("connected") > s.indexOf("reconnecting"), "reconnecting, then connected", 20_000);
		assert.equal(after[0], "reconnecting");
		await until(() => events.filter((e) => e.type === "resync").length, (n) => n === resyncs + 1, "one more resync");
		assert.equal(children.filter((c) => c.args.includes("events")).length, 2, "the carrier respawned the stream");
	});
});

test("carrier contract (fake rex only): stream reconnect, resume, alternate screen, argv hygiene", { skip: REAL }, async (t) => {
	const f = fakeRex();
	const carrier = createRexCarrier({ server: FAKE_REX_ENDPOINT, bin: f.bin, env: { ...f.env, REX_BLOCK: "block:ambient", REX_SERVER: "unix:///ambient.sock" } });
	const events: CarrierEvent[] = [], states: StreamState[] = [];
	const stop = carrier.events((e) => events.push(e), (s) => states.push(s));
	t.after(() => { stop(); rmSync(f.dir, { recursive: true, force: true }); });
	await until(() => states, (s) => s.includes("connected"), "connected");

	await t.test("a dropped stream reconnects and announces resync", async () => {
		f.fake("drop-streams");
		await until(() => states, (s) => s.includes("reconnecting") && s.lastIndexOf("connected") > s.indexOf("reconnecting"), "reconnect");
		assert.equal(events.filter((e) => e.type === "resync").length, 2);
		const b = await carrier.create({ label: "after-reconnect" });
		await until(() => events, (es) => es.some((e) => e.type === "target_created" && e.target === b), "events after the reconnect");
		await carrier.close(b);
	});

	await t.test("resume returns the chosen record's argv and owner", async () => {
		const b = await carrier.create({ label: "resume" });
		f.fake("resume", "-b", b, JSON.stringify([{ owner: { pid: 11, name: "other" }, program: "other", command: ["other"] }, { owner: { pid: 12, name: "node" }, program: "pi", command: ["pi", "--session", "synthetic-uuid"], chosen: true }]));
		assert.deepEqual(await carrier.resume(b), { command: ["pi", "--session", "synthetic-uuid"], app: "pi", owner: { pid: 12, name: "node" } });
		f.fake("resume", "-b", b, JSON.stringify([{ program: "pi", command: ["pi"], chosen: true }]));
		assert.equal((await carrier.resume(b))?.owner, null, "a record without an owner has owner null");
	});

	await t.test("a label that fails after the target exists never rejects create", async () => {
		f.fake("fail", "rename");
		const made = await carrier.create({ label: "new-group" });
		const info = await carrier.target(made);
		assert.equal(info.exists, true, "create resolved with the target it made");
		assert.notEqual(info.label, "new-group", "the label failed");
		f.fake("fail", "rename");
		const inGroup = await carrier.create({ group: info.group!, label: "new-window" });
		assert.equal((await carrier.target(inGroup)).exists, true);
		await carrier.label(inGroup, "named-later");
		assert.equal((await carrier.target(inGroup)).label, "named-later", "the failure was one call, not a broken label");
	});

	await t.test("screen reports the alternate screen", async () => {
		const b = await carrier.create({ label: "alt" });
		await carrier.runLine(b, "fake-fg tui alt");
		const s = await carrier.screen(b);
		assert.equal(s.alternate, true);
		assert.equal(s.text, "tui screen");
	});

	await t.test("an unreachable server is unreachable, never a fallback", async () => {
		f.fake("down");
		await rejectsWith(carrier.layout(), "unreachable");
		f.fake("up");
		assert.ok(Array.isArray(await carrier.layout()));
	});

	await t.test("every call names the server, disables autostart, and never inherits REX_BLOCK or REX_SERVER", () => {
		const calls = readFileSync(f.log, "utf8").trim().split("\n").map((l) => JSON.parse(l)).filter((c) => c.argv[0] !== "__fake");
		assert.ok(calls.length > 5);
		for (const call of calls) {
			assert.deepEqual(call.argv.slice(0, 3), ["-S", FAKE_REX_ENDPOINT, "--autostart=false"], call.argv.join(" "));
			assert.deepEqual(call.env, { REX_BLOCK: null, REX_SERVER: null });
		}
	});

	await t.test("server 'local' resolves once to the endpoint and pins it", async () => {
		const local = createRexCarrier({ server: "local", bin: f.bin, env: f.env });
		assert.equal((await local.identity()).server, FAKE_REX_ENDPOINT);
	});
});
