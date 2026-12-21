import "./bound.ts";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { appendFileSync, mkdirSync, readFileSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { join } from "node:path";
import { test } from "node:test";
import { controlStamp } from "../src/shared/build.ts";
import { AGENT, Agent, carrierConfig, carrierEnv, control, type Fixture, fixture, type Frame, piStart } from "./pi-fixtures.ts";
import { agentLaunch } from "../src/pi/host.ts";
import { agentModules } from "../src/pi/agent-modules.ts";

test("pi remote agent: oversized stdin config never reaches child env or exec arguments", async (t) => {
 for (const kind of ["pi-local", "pi-ssh"] as const) await t.test(kind, async (t) => {
  const f = fixture(), childFacts = join(f.dir, "child-env.jsonl");
  const cfg = Buffer.from(JSON.stringify({ ...agentModules(), ...carrierConfig, agentDir: f.agentDir, pollMs: 30, discoverMs: 150, teams: false, padding: "x".repeat(256 * 1024) })).toString("base64");
  assert.ok(Buffer.byteLength(cfg) > 128 * 1024, "payload exceeds Linux MAX_ARG_STRLEN");
  const launch = agentLaunch({ id: "synthetic", label: "synthetic", kind, remoteNode: process.execPath });
  assert.ok(launch.args.every(arg => Buffer.byteLength(arg) < 128 * 1024), "SSH and local exec arguments stay bounded");
  // Execute the exact remote shell command without a network or credentials.
  const env = { ...process.env, HOME: f.dir, ...carrierEnv(f.dir), FAKE_CARRIER_CHILD_FACTS: childFacts };
  const child = kind === "pi-local" ? spawn(launch.command, launch.args, { stdio: ["pipe", "pipe", "inherit"], env })
   : spawn("sh", ["-c", launch.args.at(-1)!], { stdio: ["pipe", "pipe", "inherit"], env });
  const agent = new Agent(child); t.after(() => agent.stop());
  child.stdin!.write(JSON.stringify({ cfg, code: readFileSync(AGENT).toString("base64") }) + "\n");
  await agent.wait(frame => frame.t === "agents" && frame.agents.length > 0, "oversized config still lists Sessions");
  const facts = readFileSync(childFacts, "utf8").trim().split("\n").map(row => JSON.parse(row));
  assert.ok(facts.length > 0, "the real agent's carrier launched children");
  for (const fact of facts) {
   assert.equal(fact.hasConfig, false, "transport payload must not reach any child");
   assert.ok(fact.maxArgBytes < 128 * 1024);
   assert.ok(fact.maxEnvBytes < 128 * 1024);
  }
 });
});

test("pi remote agent: layout in carrier order, agents carry ids, sessionId from header", async (t) => {
	const f = fixture();
	const agent = Agent.start(f);
	t.after(() => agent.stop());
	const hello = await agent.wait((x) => x.t === "hello", "hello");
	assert.equal(hello.carrier, true);
	assert.equal(hello.control, false);
	const frame = await agent.wait((x) => x.t === "agents" && x.agents.length > 0, "agents");
	assert.equal(frame.source, "carrier");
	assert.deepEqual(frame.layout, {
		workspaces: [
			{ id: "w2", label: "beta", tabs: [{ id: "w2:tC", label: "other", panes: [] }] },
			{ id: "w1", label: "alpha", tabs: [{ id: "w1:tA", label: "main", panes: ["w1:p2", "w1:p1"] }, { id: "w1:tB", label: "spare", panes: [] }] },
		],
	});
	assert.deepEqual(frame.agents.map((a: Frame) => [a.pane, a.workspace, a.tab, a.session, a.sessionId, a.status, a.control]), [
		["w1:p2", "w1", "w1:tA", f.sessionA, "sess-a", "working", null],
		["w1:p1", "w1", "w1:tA", f.sessionB, "sess-b", "idle", null],
	]);
});

test("pi remote agent: a failed layout read keeps the last listed panes and labels (failure: a loaded host published workspaceLabel null)", async (t) => {
	const f = fixture();
	const agent = Agent.start(f);
	t.after(() => agent.stop());
	await agent.wait((x) => x.t === "agents" && x.layout.workspaces.some((w: Frame) => w.label === "alpha"), "labelled layout");
	// The layout read fails, as a timed-out call does: no pass reports the panes gone.
	f.setState({ ...f.state, layoutError: "unknown" });
	await agent.wait((x) => x.t === "status" && /carrier layout failed/.test(x.state), "failed pass");
	const from = agent.frames.length;
	// Every failed pass reports its status: the second report after `from` closes a whole pass that began after it.
	const failed = (x: Frame) => x.t === "status" && /carrier layout failed/.test(x.state);
	const first = await agent.wait(failed, "next failed pass", from);
	const next = await agent.wait(failed, "a whole failed pass", agent.frames.indexOf(first) + 1);
	assert.ok(!agent.frames.slice(from, agent.frames.indexOf(next)).some((x) => x.t === "agents"), "no agents frame from a failed layout read");
	f.setState({ ...f.state, layoutError: undefined, agents: f.state.agents.map((a: Frame) => ({ ...a, agent_status: "idle" })) });
	const frame = await agent.wait((x) => x.t === "agents" && x.agents.length > 0 && x.agents.every((a: Frame) => a.status === "idle"), "pass after the failure", from);
	assert.deepEqual(frame.layout.workspaces.map((w: Frame) => [w.id, w.label]), [["w2", "beta"], ["w1", "alpha"]]);
});

test("pi remote agent: ships appended bytes and holds a partial line until it ends", async (t) => {
	const f = fixture();
	const agent = Agent.start(f, { pollMs: 30 });
	t.after(() => agent.stop());
	await agent.wait((x) => x.t === "reset" && x.path === f.sessionA && x.offset === 0, "reset");
	const head = readFileSync(f.sessionA, "utf8");
	await agent.wait((x) => x.t === "chunk" && x.path === f.sessionA && x.offset === 0 && x.data === head, "header chunk");
	appendFileSync(f.sessionA, '{"type":"message","id":"m1"');
	await new Promise((r) => setTimeout(r, 200));
	const from = agent.frames.length;
	assert.ok(!agent.frames.some((x) => x.t === "chunk" && x.path === f.sessionA && x.offset > 0), "no chunk for a partial line");
	appendFileSync(f.sessionA, '}\n{"type":"message","id":"m2"}\n');
	const chunk = await agent.wait((x) => x.t === "chunk" && x.path === f.sessionA, "appended chunk", from);
	assert.equal(chunk.offset, Buffer.byteLength(head));
	assert.equal(chunk.data, '{"type":"message","id":"m1"}\n{"type":"message","id":"m2"}\n');
});

test("pi remote agent: default discovery includes 95-hour sources and excludes 97-hour sources", async (t) => {
 const f = fixture();
 f.setState({ ...f.state, agents: [] });
 const now = Date.now();
 utimesSync(f.sessionA, new Date(now - 95 * 3600_000), new Date(now - 95 * 3600_000));
 utimesSync(f.sessionB, new Date(now - 97 * 3600_000), new Date(now - 97 * 3600_000));
 const agent = Agent.start(f); t.after(() => agent.stop());
 const frame = await agent.wait((x) => x.t === "agents", "recent discovery");
 assert.ok(frame.agents.some((a: Frame) => a.session === f.sessionA));
 assert.ok(!frame.agents.some((a: Frame) => a.session === f.sessionB));
});

test("pi remote agent: submit and abort go to a live control socket and forward its evidence", async (t) => {
	const f = fixture();
	const ctl = await control(f, f.sessionA);
	// A live Session that no carrier target shows is still reported, with no pane.
	const orphan = join(f.agentDir, "sessions", "--work--", "c.jsonl");
	writeFileSync(orphan, `${JSON.stringify({ type: "session", id: "sess-c" })}\n`);
	const dir = join(f.agentDir, "hc-control");
	const server = createServer((c) => c.on("data", (d) => {
		const req = JSON.parse(String(d));
		c.write(`${JSON.stringify({ id: req.id, ok: true, value: { sessionId: "sess-c", sessionFile: orphan, nonce: "n-c", idle: true, compacting: false, pending: { steer: 0, followUp: 0 } } })}\n`);
	}));
	await new Promise<void>((resolve) => server.listen(join(dir, "sess-c.sock"), resolve));
	writeFileSync(join(dir, "sess-c.json"), JSON.stringify({ schema: "hc-control/1", sessionId: "sess-c", sessionFile: orphan, pid: process.pid, nonce: "n-c" }));
	const agent = Agent.start(f);
	t.after(() => { agent.stop(); ctl.close(); server.close(); });

	const frame = await agent.wait((x) => x.t === "agents" && x.agents.length === 3, "agents with control");
	const a = frame.agents.find((x: Frame) => x.session === f.sessionA);
	assert.deepEqual(a.control, { live: true, idle: false, compacting: false, stamp: controlStamp(), pending: { steer: 0, followUp: 1 }, submissions: [] });
	const c = frame.agents.find((x: Frame) => x.session === orphan);
	assert.equal(c.pane, null);
	assert.equal(c.sessionId, "sess-c");
	assert.equal(c.control.idle, true);

	const ack = await agent.request({ t: "submit", id: 1, session: f.sessionA, pane: "w1:p2", text: "look at the tests", deliverAs: "followUp" });
	assert.deepEqual([ack.ok, ack.via, ack.evidence, ack.entryId], [true, "control", "admitted", "e-42"]);
	assert.deepEqual(ctl.requests.filter((r) => r.op === "submit").map((r) => [r.text, r.deliverAs]), [["look at the tests", "followUp"]]);
	const stop = await agent.request({ t: "abort", id: 2, session: f.sessionA });
	assert.deepEqual([stop.ok, stop.via, stop.evidence], [true, "control", "aborted"]);
	assert.deepEqual(f.carrierCalls(), [], "no keys were sent");
});

test("pi remote agent: without a live descriptor, submit uses carrier keys after the binding recheck", async (t) => {
	const f = fixture();
	// Stale descriptor: the socket answers with another nonce, so it cannot pass for the live Session.
	const ctl = await control(f, f.sessionB, { nonce: "n-new", descriptorNonce: "n-old" });
	const agent = Agent.start(f);
	t.after(() => { agent.stop(); ctl.close(); });
	const frame = await agent.wait((x) => x.t === "agents" && x.agents.length > 0, "agents");
	assert.equal(frame.agents.find((x: Frame) => x.session === f.sessionB).control, null);

	// Nonce mismatch: idle agent, a steer types the text and Enter starts a turn.
	const steer = await agent.request({ t: "submit", id: 1, session: f.sessionB, pane: "w1:p1", text: "hello", deliverAs: "steer" });
	assert.deepEqual([steer.ok, steer.via, steer.evidence], [true, "keys", "sent"]);
	assert.ok(!ctl.requests.some((r) => r.op === "submit"));
	// No descriptor at all, busy agent: steer types and presses Enter; follow-up types the text, then alt+enter.
	const busySteer = await agent.request({ t: "submit", id: 2, session: f.sessionA, text: "steer me", deliverAs: "steer" });
	assert.equal(busySteer.evidence, "sent");
	const follow = await agent.request({ t: "submit", id: 3, session: f.sessionA, pane: "w1:p2", text: "after this", deliverAs: "followUp" });
	assert.deepEqual([follow.ok, follow.via, follow.evidence], [true, "keys", "sent"]);
	const stop = await agent.request({ t: "abort", id: 4, session: f.sessionA, pane: "w1:p2" });
	assert.deepEqual([stop.ok, stop.evidence], [true, "sent"]);
	const idle = await agent.request({ t: "abort", id: 5, session: f.sessionB, pane: "w1:p1" });
	assert.deepEqual([idle.ok, idle.via, idle.evidence], [true, "keys", "idle"]);
	assert.deepEqual(f.carrierCalls(), [
		["type", "w1:p1", "hello"],
		["keys", "w1:p1", "enter"],
		["type", "w1:p2", "steer me"],
		["keys", "w1:p2", "enter"],
		["type", "w1:p2", "after this"],
		["keys", "w1:p2", "alt+enter"],
		["keys", "w1:p2", "esc"],
	]);
});

test("pi remote agent: key tokens are configurable; a changed binding is refused", async (t) => {
	const f = fixture();
	const agent = Agent.start(f, { keys: { followUp: ["enter"] } });
	t.after(() => agent.stop());
	await agent.wait((x) => x.t === "agents" && x.agents.length > 0, "agents");
	// The pane now hosts another Session: never type into it.
	f.setState({ ...f.state, agents: f.state.agents.map((a: Frame) => a.pane_id === "w1:p2" ? { ...a, agent_session: { kind: "path", agent: "pi", value: f.sessionB } } : a) });
	const refused = await agent.request({ t: "submit", id: 1, session: f.sessionA, pane: "w1:p2", text: "x", deliverAs: "steer" });
	assert.deepEqual([refused.ok, refused.via, refused.error.code], [false, "keys", "binding_changed"]);
	// An exited Pi's record still names this Session, but a new Pi holds the pane: its owner is not the foreground.
	f.setState({ ...f.state, agents: f.state.agents.map((a: Frame) => a.pane_id === "w1:p2" ? { ...a, agent_session: { kind: "path", agent: "pi", value: f.sessionA }, resumeOwner: { pid: 4242, name: "node" } } : a) });
	const stale = await agent.request({ t: "submit", id: 5, session: f.sessionA, pane: "w1:p2", text: "x", deliverAs: "steer" });
	assert.deepEqual([stale.ok, stale.via, stale.error.code], [false, "keys", "binding_changed"]);
	const missing = await agent.request({ t: "abort", id: 2, session: f.sessionA, pane: "w9:none" });
	assert.equal(missing.error.code, "binding_changed");
	assert.deepEqual(f.carrierCalls(), []);
	// A blocked agent shows a dialog; typed text would answer it.
	f.setState({ ...f.state, agents: f.state.agents.map((a: Frame) => a.pane_id === "w1:p1" ? { ...a, agent_status: "blocked" } : a) });
	const blocked = await agent.request({ t: "submit", id: 3, session: f.sessionB, pane: "w1:p1", text: "y", deliverAs: "steer" });
	assert.equal(blocked.error.code, "agent_blocked");
	f.setState({ ...f.state, agents: f.state.agents.map((a: Frame) => a.pane_id === "w1:p1" ? { ...a, agent_status: "working" } : a) });
	const follow = await agent.request({ t: "submit", id: 4, session: f.sessionB, pane: "w1:p1", text: "later", deliverAs: "followUp" });
	assert.equal(follow.ok, true);
	assert.deepEqual(f.carrierCalls(), [["type", "w1:p1", "later"], ["keys", "w1:p1", "enter"]]);
});

test("pi remote agent: keys reach a target whose carrier names its Session file by another path (failure: binding_changed when Pi's spelling was not the canonical one)", async (t) => {
	const f = fixture();
	// Pi wrote the file through a link to the sessions directory; the hub's copy holds the real path, so the real path
	// is the file's canonical one and the resume record's spelling is not.
	const link = join(f.dir, "linked-sessions");
	symlinkSync(join(f.agentDir, "sessions"), link);
	const linked = join(link, "--work--", "a.jsonl");
	f.setState({ ...f.state, spellings: { [f.sessionA]: linked } });
	const agent = Agent.start(f, { offsets: { [f.sessionA]: 0 } });
	t.after(() => agent.stop());
	const frame = await agent.wait((x) => x.t === "agents" && x.agents.some((a: Frame) => a.pane === "w1:p2"), "agents");
	assert.equal(frame.agents.find((a: Frame) => a.pane === "w1:p2").session, f.sessionA, "the row carries the canonical path");
	const follow = await agent.request({ t: "submit", id: 1, session: f.sessionA, pane: "w1:p2", text: "after this", deliverAs: "followUp" });
	assert.deepEqual([follow.ok, follow.via, follow.evidence, follow.error?.code], [true, "keys", "sent", undefined]);
	const stop = await agent.request({ t: "abort", id: 2, session: f.sessionA, pane: "w1:p2" });
	assert.deepEqual([stop.ok, stop.evidence, stop.error?.code], [true, "sent", undefined]);
	assert.deepEqual(f.carrierCalls(), [["type", "w1:p2", "after this"], ["keys", "w1:p2", "alt+enter"], ["keys", "w1:p2", "esc"]]);
});

test("pi remote agent: a Team worker's pane closes like any pane, with or without Team state", async (t) => {
	for (const availability of ["unavailable", "available"] as const) {
		const f = fixture();
		// Pi Team Bright's observation: unavailable, or Session B's pane w1:p1 is a teammate.
		const snapshotFile = join(f.dir, "snapshot.json");
		writeFileSync(snapshotFile, JSON.stringify({
			schema: "pi-teams-observation/1", availability, issues: availability === "unavailable" ? [{ code: "store_locked" }] : [],
			teams: availability === "unavailable" ? [] : [{ teamName: "crew", memberships: [{
				membershipId: "m1", memberName: "w1", coordinationRole: "teammate", lifecycle: { state: "current" },
				terminalTarget: { backend: "rex", kind: "block", targetId: "w1:p1" }, session: { kind: "pi-jsonl-path", locator: f.sessionB },
			}] }],
		}));
		const observation = join(f.dir, "observation.mjs");
		writeFileSync(observation, `import { readFileSync } from "node:fs";\nexport const readObservationSnapshot = async () => JSON.parse(readFileSync(${JSON.stringify(snapshotFile)}, "utf8"));\n`);
		const agent = Agent.start(f, { teams: true, teamsMs: 100, ptbObservation: observation });
		t.after(() => agent.stop());
		await agent.wait((x) => x.t === "agents" && x.agents.length > 0, "agents");
		if (availability === "available") await agent.wait((x) => x.t === "teams" && x.members.length === 1, "teams", 0, 8000);
		const closed = await agent.request({ t: "close", id: 1, session: f.sessionB, pane: "w1:p1" });
		assert.equal(closed.ok, true, `${availability}: ${JSON.stringify(closed.error)}`);
		assert.deepEqual(f.carrierCalls().at(-1), ["close", "w1:p1"], `${availability}: the close reaches the carrier`);
	}
});

test("pi remote agent: spawn ledger and start outcomes", async (t) => {
	const f = fixture();
	// shellReadyMs is a wall-clock window, not a number of attempts. This agent keeps the production window, so a shell
	// that reaches its prompt is started however slowly it starts. The give-up case below uses a short window.
	const agent = Agent.start(f);
	t.after(() => agent.stop());
	await agent.wait((x) => x.t === "agents" && x.agents.length > 0, "agents");

	// Two concurrent spawns with one requestId while the carrier is slow to create: one create; the other cannot know yet.
	const spawn = (id: number, requestId: string) => agent.request({ t: "spawn", id, requestId, sessionId: requestId, cwd: "/work", beside: "w1:p2", name: "x" });
	const creates = () => f.carrierCalls().filter((c) => c[0] === "create").length;
	f.setState({ ...f.state, createDelayMs: 200 });
	const twin = randomUUID();
	const [first, second] = await Promise.all([spawn(3, twin), spawn(4, twin)]);
	assert.deepEqual([first.ok, first.via, first.evidence, second.ok, second.error?.code], [true, "carrier", "started", false, "outcome_unknown"]);
	assert.equal(creates(), 1);
	const made = f.carrierCalls().find((c) => c[0] === "create")![1];
	assert.deepEqual([made.beside, made.direction, made.cwd, made.focus], ["w1:p2", "right", "/work", false]);
	assert.deepEqual(f.carrierCalls().filter((c) => c[0] === "runLine").map((c) => c[2]), [piStart(f, `--session-id ${twin}`)], "Pi starts in the shell with the Session id");
	f.setState({ ...f.state, createDelayMs: 0 });

	const busyRequestId = randomUUID();
	const unknownRequestId = randomUUID();
	const stuckRequestId = randomUUID();
	const goneRequestId = randomUUID();
	// A new target's shell is still starting: AmPi waits until the shell owns the terminal, then types the start once.
	const runs = () => f.carrierCalls().filter((c) => c[0] === "runLine").length;
	const runsBefore = runs();
	f.setState({ ...f.state, shellStartingCalls: 2 });
	const late = await spawn(11, randomUUID());
	assert.deepEqual([late.ok, late.evidence, runs() - runsBefore], [true, "started", 1]);
	// A shell that never owns the terminal in shellReadyMs is a refusal, and the pane is named.
	const short = Agent.start(f, { shellReadyMs: 600 });
	t.after(() => short.stop());
	await short.wait((x) => x.t === "agents" && x.agents.length > 0, "agents");
	f.setState({ ...f.state, foregroundProgram: { pid: 1, name: "vim" } });
	const busy = await short.request({ t: "spawn", id: 5, requestId: busyRequestId, sessionId: busyRequestId, cwd: "/work", beside: "w1:p2", name: "x" });
	short.stop();
	assert.deepEqual([busy.ok, busy.error.code, typeof busy.pane], [false, "busy", "string"]);
	assert.match(busy.error.message, /did not own the terminal within 1 s/);
	f.setState({ ...f.state, foregroundProgram: undefined, runLineError: "unknown" });
	// A start that may have run is `unknown`, and the first prompt is not typed into an unproven pane.
	const unknown = await agent.request({ t: "spawn", id: 6, requestId: unknownRequestId, sessionId: unknownRequestId, cwd: "/work", beside: "w1:p2", prompt: "hi" });
	assert.deepEqual([unknown.ok, unknown.via, unknown.evidence, unknown.submitted?.error?.code], [true, "carrier", "unknown", "not_started"]);
	f.setState({ ...f.state, runLineError: undefined });
	const ledger = join(f.agentDir, "hc-control", "spawns", `${unknownRequestId}.json`);
	assert.equal(statSync(ledger).mode & 0o777, 0o600);
	assert.equal(statSync(join(f.agentDir, "hc-control", "spawns")).mode & 0o777, 0o700);
	assert.equal(JSON.parse(readFileSync(ledger, "utf8")).state, "unknown");
	// Repeats answer from the ledger; an attempt that stopped while creating is never created again.
	assert.equal(creates(), 4);
	assert.deepEqual([(await spawn(7, busyRequestId)).error.code, (await spawn(8, unknownRequestId)).evidence], ["busy", "unknown"]);
	writeFileSync(join(f.agentDir, "hc-control", "spawns", `${stuckRequestId}.json`), JSON.stringify({ state: "splitting" }));
	const stuck = await spawn(9, stuckRequestId);
	assert.deepEqual([stuck.ok, stuck.error.code], [false, "outcome_unknown"]);
	assert.equal(creates(), 4);
	// An explicit create refusal carries the carrier's code.
	const gone = await agent.request({ t: "spawn", id: 10, requestId: goneRequestId, sessionId: goneRequestId, cwd: "/work", beside: "w9:none" });
	assert.deepEqual([gone.ok, gone.error.code], [false, "not_found"]);
	// A spawn without a live control types the first prompt into the new Pi's editor, which writes the Session file.
	const typedId = randomUUID();
	const typed = await agent.request({ t: "spawn", id: 12, requestId: typedId, sessionId: typedId, cwd: "/work", beside: "w1:p2", prompt: "first words" });
	assert.deepEqual([typed.ok, typed.evidence, typed.submitted], [true, "started", { via: "keys", evidence: "sent" }]);
	assert.deepEqual(f.carrierCalls().slice(-2), [["type", typed.pane, "first words"], ["keys", typed.pane, "enter"]]);
});

test("pi remote agent: AMPI_TRACE records frames, carrier calls, control requests, and reads on the epoch clock without text or paths", async (t) => {
	const f = fixture();
	const runDir = join(f.dir, "run");
	mkdirSync(runDir);
	const ctl = await control(f, f.sessionA);
	t.after(() => ctl.close());
	const before = (performance.timeOrigin + performance.now()) * 1000;
	process.env.AMPI_TRACE = runDir;
	const agent = Agent.start(f, { host: "devbox" });
	delete process.env.AMPI_TRACE;
	await agent.wait((x) => x.t === "chunk" && x.path === f.sessionA, "chunk");
	const ack = await agent.request({ t: "submit", id: 1, session: f.sessionA, text: "owner secret words", deliverAs: "followUp" });
	assert.equal(ack.via, "control");
	const exited = new Promise((resolve) => agent.child.once("exit", resolve));
	agent.stop();
	await exited;
	const after = (performance.timeOrigin + performance.now()) * 1000;
	const raw = readFileSync(join(runDir, `trace-${agent.child.pid}-0.json`), "utf8");
	const events = JSON.parse(raw).traceEvents as Frame[];
	assert.deepEqual(events.filter((e) => e.ph === "M").map((e) => [e.name, e.pid, e.tid, e.args.name]), [
		["process_name", agent.child.pid, 0, "remote-agent:devbox"],
		["thread_name", agent.child.pid, 0, "main"],
	]);
	const names = new Set(events.map((e) => e.name));
	for (const name of ["hello", "frame hello", "frame agents", "frame chunk", "carrier layout", "carrier identity", "control status", "control submit", "read", "discover"]) assert.ok(names.has(name), `${name} is traced`);
	for (const e of events.filter((x) => x.ph !== "M")) {
		assert.ok(e.ts >= before && e.ts <= after, `${e.name} is on the epoch µs clock`);
		if (e.ph === "X") assert.ok(e.dur >= 0);
	}
	assert.ok(events.some((e) => e.name === "read" && e.args.bytes > 0));
	assert.ok(!raw.includes("owner secret words") && !raw.includes(f.dir), "no owner text or paths in the trace");
});

// The agent's output path under a slow or failing pipe. FAULT_ENOBUFS fails that many fd-1 writes; the pre-fix
// agent wrote through process.stdout, where libuv reports the same errno as a stream error.
const FAULT = `const fs = require("fs");
let left = Number(process.env.FAULT_ENOBUFS || 0);
const write = fs.write;
const enobufs = () => Object.assign(new Error("ENOBUFS: no buffer space available, write"), { code: "ENOBUFS", errno: -55, syscall: "write" });
fs.write = function (fd, ...rest) {
  if (fd === 1 && left > 0) { left--; return process.nextTick(rest[rest.length - 1], enobufs()); }
  return write.call(this, fd, ...rest);
};
setTimeout(() => { if (process.stdout.listenerCount("error")) process.stdout.emit("error", enobufs()); }, 300);
`;

function startPiped(f: Fixture, env: Record<string, string> = {}) {
	const preload = join(f.dir, "fault.cjs");
	writeFileSync(preload, FAULT);
	const cfg = { ...carrierConfig, agentDir: f.agentDir, pollMs: 30, discoverMs: 150, teams: false, controlStatusMs: 300 };
	const child = spawn(process.execPath, ["--require", preload, AGENT], {
		stdio: ["pipe", "pipe", "pipe"],
		env: {
			...process.env, HOME: f.dir, HCM_CFG: Buffer.from(JSON.stringify(cfg)).toString("base64"), ...carrierEnv(f.dir), ...env,
		},
	});
	let stderr = "";
	child.stderr!.on("data", (d) => { stderr += d; });
	return { agent: new Agent(child), stderr: () => stderr };
}

/** Chunks of one Session must tile its bytes: in order, no gap, no repeat. */
function tiled(frames: Frame[], path: string): string {
	let at = 0, data = "";
	for (const c of frames.filter((x) => x.t === "chunk" && x.path === path)) {
		assert.equal(c.offset, at, "chunks arrive in order with no gap");
		at += Buffer.byteLength(c.data);
		data += c.data;
	}
	return data;
}

test("pi remote agent: transient ENOBUFS on stdout is retried; the agent stays and frames arrive in order", async (t) => {
	const f = fixture();
	const { agent, stderr } = startPiped(f, { FAULT_ENOBUFS: "6" });
	t.after(() => agent.stop());
	await agent.wait((x) => x.t === "hello", "hello");
	await new Promise((r) => setTimeout(r, 500)); // past the injected stream error
	for (let i = 0; i < 50; i++) appendFileSync(f.sessionA, `${JSON.stringify({ type: "message", id: `m${i}` })}\n`);
	const ack = await agent.request({ t: "submit", id: 1, session: "/nowhere.jsonl", text: "x", deliverAs: "steer" });
	assert.equal(ack.ok, false);
	await agent.wait((x) => x.t === "chunk" && x.path === f.sessionA && x.data.includes('"m49"'), "last chunk");
	assert.equal(tiled(agent.frames, f.sessionA), readFileSync(f.sessionA, "utf8"));
	assert.equal(agent.child.exitCode, null, `agent alive; stderr: ${stderr()}`);
	assert.equal(agent.child.signalCode, null);
});

test("pi remote agent: a reader that stops for a while gets every byte once it resumes", async (t) => {
	const f = fixture();
	const line = `${JSON.stringify({ type: "message", text: "y".repeat(4000) })}\n`;
	appendFileSync(f.sessionA, line.repeat(6000)); // ~24 MB: three times the pump's high-water mark
	const { agent, stderr } = startPiped(f);
	t.after(() => agent.stop());
	await agent.wait((x) => x.t === "hello", "hello");
	agent.child.stdout!.pause();
	await new Promise((r) => setTimeout(r, 1500));
	agent.child.stdout!.resume();
	const size = statSync(f.sessionA).size;
	await agent.wait((x) => x.t === "chunk" && x.path === f.sessionA && x.offset + Buffer.byteLength(x.data) === size, "last byte", 0, 30_000);
	assert.equal(tiled(agent.frames, f.sessionA), readFileSync(f.sessionA, "utf8"));
	assert.equal(agent.child.exitCode, null, `agent alive; stderr: ${stderr()}`);
});

test("pi remote agent: a response overtakes queued Session bytes at a frame boundary", async (t) => {
	const f = fixture();
	const line = `${JSON.stringify({ type: "message", text: "z".repeat(4000) })}\n`;
	appendFileSync(f.sessionA, line.repeat(6000)); // ~24 MB: the pump fills its queue to the high-water mark
	const { agent, stderr } = startPiped(f);
	t.after(() => agent.stop());
	await agent.wait((x) => x.t === "chunk" && x.path === f.sessionA, "first chunk", 0, 30_000);
	agent.child.stdout!.pause();
	const paused = agent.frames.length;
	await new Promise((r) => setTimeout(r, 1500));
	agent.child.stdin!.write(`${JSON.stringify({ t: "submit", id: 7, session: "/nowhere.jsonl", text: "x", deliverAs: "steer" })}\n`);
	await new Promise((r) => setTimeout(r, 500)); // the agent queues its answer
	agent.child.stdout!.resume();
	const ack = await agent.wait((x) => x.t === "ack" && x.id === 7, "ack", 0, 30_000);
	// Before the ack: at most the frame in flight, plus what the pipe and this reader buffer.
	const ahead = agent.frames.slice(paused, agent.frames.indexOf(ack)).filter((x) => x.t === "chunk").reduce((n, x) => n + Buffer.byteLength(x.data), 0);
	assert.ok(ahead < 3 << 20, `${ahead} Session bytes arrived before the ack`);
	const size = statSync(f.sessionA).size;
	await agent.wait((x) => x.t === "chunk" && x.path === f.sessionA && x.offset + Buffer.byteLength(x.data) === size, "last byte", 0, 30_000);
	assert.equal(tiled(agent.frames, f.sessionA), readFileSync(f.sessionA, "utf8"));
	assert.equal(agent.child.exitCode, null, `agent alive; stderr: ${stderr()}`);
});

// Contract: docs/pi-backend.md / Arc frames. A status reports state whose receipt the hub already holds.
// Failure seen: the arc-v2 contract test read status idle for a rebuild beside the previous receipt.
test("pi remote agent: Arc frames keep their order when Session bytes are queued", async (t) => {
	const f = fixture();
	const line = `${JSON.stringify({ type: "message", text: "w".repeat(4000) })}\n`;
	appendFileSync(f.sessionA, line.repeat(6000)); // ~24 MB: the pump fills its queue to the high-water mark
	const { agent, stderr } = startPiped(f);
	t.after(() => agent.stop());
	// A synthetic relay emits one command's frames in the service relay's order: ack, then one poll's receipt and status.
	const relay = `export function relay(_body, { emit }) { return { command(m) {
		emit({ t: "arc.ack", requestId: m.requestId, result: { outcome: "accepted", buildId: "b1" } });
		emit({ t: "arc.receipt", revision: 2, sessionRef: m.sessionRef, receipt: { asOfCount: 1 } });
		emit({ t: "arc.status", generation: "g", seq: 1, service: {}, statuses: [{ sessionRef: m.sessionRef, buildId: "b1", state: "idle" }], scheduled: [] });
	}, async close() {} }; }`;
	agent.send({ t: "arc.bundle", bundle: relay, known: {} });
	await agent.wait((x) => x.t === "chunk" && x.path === f.sessionA, "first chunk", 0, 30_000);
	agent.child.stdout!.pause(); // hold: the agent's stdout write blocks and Session frames stay queued
	const paused = agent.frames.length;
	await new Promise((r) => setTimeout(r, 1500));
	agent.send({ t: "arc.request", requestId: "r1", sessionRef: "pi:sess-a", kind: "rebuild", requester: "test" });
	await new Promise((r) => setTimeout(r, 500)); // the relay emits while Session frames wait
	agent.child.stdout!.resume();
	const status = await agent.wait((x) => x.t === "arc.status", "arc.status", paused, 30_000);
	const receipt = await agent.wait((x) => x.t === "arc.receipt", "arc.receipt", paused, 30_000);
	assert.ok(agent.frames.indexOf(receipt) < agent.frames.indexOf(status), "the receipt arrives before the status that reports it");
	const ahead = agent.frames.slice(paused, agent.frames.indexOf(status)).filter((x) => x.t === "chunk").reduce((n, x) => n + Buffer.byteLength(x.data), 0);
	assert.ok(ahead < 3 << 20, `${ahead} Session bytes arrived before the Arc status`);
	assert.equal(agent.child.exitCode, null, `agent alive; stderr: ${stderr()}`);
});

test("pi remote agent: an unreachable carrier is checked again, and no herdr on PATH is ever called", async (t) => {
	const f = fixture();
	// A decoy `herdr` first on PATH stands in for an old Herdr install. Any call to it is the failure.
	const decoyDir = join(f.dir, "decoy");
	mkdirSync(decoyDir);
	const decoyLog = join(f.dir, "decoy.log");
	writeFileSync(join(decoyDir, "herdr"), `#!/bin/sh\necho "$*" >> '${decoyLog}'\necho '{}'\n`, { mode: 0o755 });
	f.setState({ ...f.state, unreachable: true });
	const { agent, stderr } = startPiped(f, { PATH: `${decoyDir}:${process.env.PATH}` });
	t.after(() => agent.stop());
	const hello = await agent.wait((x) => x.t === "hello", "hello", 0, 10_000);
	assert.equal(hello.carrier, true, "the carrier module loaded");
	await agent.wait((x) => x.t === "status" && /carrier unreachable/.test(x.state), "unreachable status");
	const down = await agent.wait((x) => x.t === "agents", "agents while the carrier is down");
	assert.ok(down.agents.every((a: Frame) => a.pane === null), "no pane without the carrier");
	f.setState({ ...f.state, unreachable: false });
	const frame = await agent.wait((x) => x.t === "agents" && x.source === "carrier" && x.agents.some((a: Frame) => a.pane), "agents once the carrier answers", 0, 10_000);
	assert.deepEqual(frame.agents.filter((a: Frame) => a.pane).map((a: Frame) => a.sessionId), ["sess-a", "sess-b"]);
	assert.throws(() => readFileSync(decoyLog), "the decoy herdr never ran");
	assert.deepEqual(stderr().split("\n").filter((l) => l.startsWith("remote-agent carrier:")), ["remote-agent carrier: loaded"]);
});

test("pi remote agent: every exit names its reason on stderr", async (t) => {
	const f = fixture();
	const { agent, stderr } = startPiped(f);
	t.after(() => agent.stop());
	await agent.wait((x) => x.t === "hello", "hello");
	const exited = new Promise((r) => agent.child.on("close", r));
	agent.child.stdin!.end();
	assert.equal(await exited, 0);
	assert.match(stderr(), /remote-agent exit 0: stdin end/);
	const g = startPiped(fixture());
	await g.agent.wait((x) => x.t === "hello", "hello");
	const killed = new Promise((r) => g.agent.child.on("close", (code) => r(code)));
	g.agent.child.kill("SIGTERM");
	assert.equal(await killed, 143);
	assert.match(g.stderr(), /remote-agent exit 143: SIGTERM/);
});
