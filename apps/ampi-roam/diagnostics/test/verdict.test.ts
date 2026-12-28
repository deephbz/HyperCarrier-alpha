// The judgement alone, over many states. Detects: a false alarm about work that moves or just changed, a stop that
// nobody is told about, and a stuck row without a reason.
import assert from "node:assert/strict";
import { test } from "node:test";
import { type Agent, type Compaction, LIMITS, type Row } from "../contract.ts";
import { type CompactionFacts, judgeCompaction, judgeTeam, retryText, type TeamFacts } from "../verdict.ts";

const NOW = 1_800_000_000_000, OLD = NOW - 10 * LIMITS.graceMs;
const agent = (name: string, more: Partial<Agent> = {}): Agent => ({ name, conversation: name as never, swarm: "a/", run: "idle", ledger: true, lastAt: OLD, ...more });
const row = (key: string, more: Partial<Row> = {}): Row => ({ swarm: "a/", key, version: 1, state: "open", owner: "a/one", goal: "g", note: "", waitsFor: [], updatedAt: OLD, updatedBy: "main", ...more });
const team = (more: Partial<TeamFacts>) => judgeTeam({ at: NOW, main: "idle", mainLastAt: OLD, agents: [agent("a/one")], rows: [], gone: new Set(), waits: [], paused: false, ...more });
const codes = (more: Partial<TeamFacts>) => team(more).problems.map(({ code }) => code);

test("a main agent that goes on by itself is no team at rest, and the words say when", () => {
	assert.deepEqual(codes({ rows: [row("x")], retrying: true }).filter((code) => code === "at-rest"), []);
	assert.deepEqual(codes({ rows: [row("x")] }).filter((code) => code === "at-rest"), ["at-rest"]);
	const text = (tries: number, wait?: number) => retryText({ tries, limit: 18, all: tries, nextAt: wait === undefined ? undefined : NOW + wait }, NOW);
	assert.equal(text(2, 12 * 60_000), "The last request to the model provider failed. The main agent goes on by itself in about 12 min (attempt 3 of 18).");
	assert.match(text(0, -5), /by itself in a minute \(attempt 1 of 18\)/);
	assert.equal(text(18), "The last request to the model provider failed. The main agent does not go on by itself any more, after 18 attempts. Write to it to go on.");
});

test("each way to stop is named with what to do", () => {
	const busy = { main: "working" } as const;
	assert.deepEqual(codes({ ...busy, rows: [row("x")] }), ["not-started"]);
	assert.deepEqual(codes({ ...busy, rows: [row("x", { state: "doing" })] }), ["not-moving"]);
	const { owner: _, ...free } = row("x");
	assert.deepEqual(codes({ ...busy, rows: [free] }), ["no-owner"]);
	assert.deepEqual(codes({ ...busy, rows: [row("x")], agents: [agent("a/one", { run: "failed", reason: "model_error" })] }), ["owner-failed"]);
	assert.deepEqual(codes({ ...busy, rows: [row("x")], agents: [agent("a/one", { ledger: false })] }), ["no-ledger"]);
	const lost = row("x");
	assert.deepEqual(codes({ ...busy, rows: [lost], agents: [], gone: new Set([lost]) }), ["owner-gone"]);
	assert.deepEqual(codes({ ...busy, rows: [row("x", { waitsFor: ["y"] }), row("y", { state: "failed" })] }), ["waits-for-dead"]);
	assert.deepEqual(codes({ ...busy, rows: [row("x")], agents: [agent("a/one", { run: "stopped" })] }), ["owner-stopped"]);
	const dead = agent("a/one", { run: "failed", reason: "model_error" });
	assert.match(team({ agents: [dead] }).verdict.text, /a\/one failed: the model's request failed\. Message.*archive it/, "also without a row");
	assert.deepEqual(codes({ agents: [agent("a/one", { run: "stopped", unread: 1 })] }), ["unread"]);
	assert.deepEqual(codes({ agents: [{ ...dead, unread: 1 }] }), ["agent-failed"], "one problem for one agent");
	const wait = (from: string, to: string) => ({ from, to, since: OLD });
	assert.deepEqual(team({ waits: [wait("a", "b"), wait("b", "a")] }).problems.map(({ text }) => text), ["a and b wait for each other, and none can go on. Stop one of them, then send it a message."]);
	assert.match(team({ waits: [wait("x", "a"), wait("a", "free"), wait("a", "b"), wait("b", "c"), wait("c", "a"), wait("d", "e"), wait("e", "d")] }).problems.map(({ text }) => text).join(), /^a, b and c wait for one another in a circle.*d and e wait for each other/);
	assert.match(team({ main: "stopped", rows: [row("x", { state: "blocked" })] }).verdict.text, /was stopped.*Write to it/);
});

test("work that moves, just changed or waits for live work raises nothing", () => {
	const rows = [row("x", { state: "doing" })];
	assert.deepEqual(codes({ rows, agents: [agent("a/one", { run: "working" })] }), []);
	assert.deepEqual(codes({ rows, agents: [agent("a/one", { lastAt: NOW - 1000 })] }), []);
	assert.deepEqual(codes({ rows: [row("x", { updatedAt: NOW - 1000 })] }), []);
	assert.deepEqual(codes({ agents: [agent("a/one", { run: "working" }), agent("a/two")], rows: [...rows, row("y", { owner: "a/two", waitsFor: ["x"] })] }), []);
	assert.deepEqual(codes({ rows: [row("x", { state: "done" })] }), []);
	const { owner: _, ...free } = row("y");
	const busy = [agent("a/one", { run: "working" })];
	assert.deepEqual(codes({ rows: [...rows, free], agents: busy }), [], "a free row in the queue of a swarm that works");
	assert.deepEqual(codes({ rows: [...rows, { ...free, swarm: "b/" }], agents: busy }), ["no-owner"], "nobody works in its swarm");
	assert.deepEqual(codes({ rows: [...rows, row("m", { owner: "main", state: "doing" })], agents: busy }), [], "main waits for its team");
	assert.deepEqual(codes({ agents: [agent("a/one", { run: "stopped" })] }), [], "a stop is a decision");
	assert.deepEqual(codes({ agents: [agent("a/one", { run: "failed", lastAt: NOW - 1000 })] }), []);
	assert.deepEqual(codes({ agents: [agent("a/one", { run: "working", unread: 3 })] }), [], "it reads them when its step ends");
	assert.deepEqual(codes({ waits: [{ from: "a", to: "b", since: OLD }, { from: "b", to: "c", since: OLD }, { from: "x", to: "b", since: OLD }] }), [], "whoever is waited for works");
	assert.deepEqual(codes({ waits: [{ from: "a", to: "b", since: OLD }, { from: "b", to: "a", since: NOW - 1000 }] }), []);
	assert.equal(team({ agents: [] }).verdict.state, "unused");
	assert.equal(team({ main: undefined }).verdict.state, "unknown");
});

test("in any state: attention exactly when a problem is listed, a stuck row is a listed problem, and rest is never silent", () => {
	let seed = 7;
	const pick = <T>(...of: T[]): T => { seed = (seed * 48271) % 2147483647; return of[seed % of.length]!; };
	for (let i = 0; i < 5000; i++) {
		const names = ["a/one", "a/two", "a/three"].slice(0, pick(0, 1, 2, 3));
		const agents = names.map((name) => agent(name, { run: pick("working", "idle", "failed", "stopped"), lastAt: pick(OLD, NOW - 1000), ledger: pick(true, true, false) }));
		const keys = ["p", "q", "r", "s"].slice(0, pick(0, 2, 4));
		const rows = keys.map((key, at) => row(key, {
			state: pick("open", "doing", "blocked", "done", "failed"), owner: pick("main", ...names), waitsFor: at > 0 ? pick([], [keys[at - 1]!]) : [], updatedAt: pick(OLD, NOW - 1000),
		}));
		const main = pick("working", "idle", "stopped", "failed"), mainLastAt = pick(OLD, NOW - 1000);
		const { verdict, problems } = team({ main, mainLastAt, agents, rows, paused: pick(true, false) });
		assert.equal(verdict.state === "attention", problems.length > 0);
		for (const one of rows) assert.equal(one.stuck !== undefined, problems.some((it) => it.row === `${one.swarm} ${one.key}`));
		for (const one of rows) if (one.stuck) assert.ok(one.state !== "done" && one.state !== "failed");
		const moves = main === "working" || agents.some(({ run }) => run === "working");
		const fresh = mainLastAt > OLD || [...agents.map(({ lastAt }) => lastAt!), ...rows.map(({ updatedAt }) => updatedAt)].some((at) => at > OLD);
		if (!moves && !fresh && rows.some(({ state }) => state === "open" || state === "doing" || state === "blocked")) assert.equal(problems[0]!.code, "at-rest");
		if (moves || fresh) assert.ok(!problems.some(({ code }) => code === "at-rest"));
	}
});

test("a compaction verdict says what happened, what comes next, and only what is wrong now", () => {
	const past = (more: Partial<Compaction>): Compaction => ({ id: 1, why: "threshold", agentWaited: false, result: "placed", writer: "model", ...more });
	const facts = (more: Partial<CompactionFacts>): CompactionFacts => ({ conversation: "1" as never, name: "main", now: { used: 100_000, startsAt: 400_000, enabled: true }, history: [], nothingToDo: 0, ...more });
	assert.deepEqual(judgeCompaction(facts({})).verdict, { state: "unused", text: "No compaction yet. The next one starts at 400K." });
	assert.equal(judgeCompaction(facts({ history: [past({ before: 390_000, after: 60_000 })] })).verdict.text,
		"Working. The last one took the context from 390K to 60K. The next one starts at 400K.");
	assert.equal(judgeCompaction(facts({ history: [past({ id: 2, result: "failed" }), past({})] })).verdict.state, "ok", "a failure that Pi Roam has left behind");
	const failed = judgeCompaction(facts({ history: [past({ result: "failed" })], failure: { reason: "model_error" } }));
	assert.equal(failed.verdict.state, "attention");
	assert.match(failed.verdict.text, /model's request failed.*Run Compact context/);
	const budget = { working: 500_000, percent: 80, applied: false, from: "this conversation" } as const;
	assert.match(judgeCompaction(facts({ now: { budget, model: "small" }, misfit: true })).verdict.text, /500K does not fit small/);
	assert.equal(judgeCompaction(facts({ now: {} })).verdict.state, "unknown");
});
