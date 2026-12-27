// Port oracle for apps/ampi/test/arc-v2-contract.test.ts. Exercise construction, not the old daemon's retry policy.
import assert from "node:assert/strict";
import test from "node:test";
import { constructArc, fingerprint, validateAnswer } from "../construct.ts";
import type { AnswerPoint, ArcAnswer, ArcReceipt, BuildRecord } from "../shared.ts";
import type { ArcSource } from "../types.ts";

const at = "2026-01-01T00:00:00Z";
const topic = [
	"Keep **charts**\n private.",
	"Charts moved.",
	"Check tides.",
	"Awaiting a port.",
	"Choose Dover.",
	"Ready.",
];
const line = (i: number) => topic[i] ?? `Signal ${i} received.`;
const id = (i: number) => String(i * 3 + 8);
const claim = (i: number, quote = line(i)) => ({ text: line(i), cites: [{ id: id(i), quote }] });
const chapter = (i: number, label: string, closed = false) => ({
	firstId: id(i),
	label,
	closed,
	summary: { scope: claim(i), bullets: [claim(i + 1)] },
});
const request: AnswerPoint = {
	...claim(2),
	kind: "request",
	state: "open",
	by: "owner",
	waits: "owner",
	title: "Choose port",
};
const rule: AnswerPoint = { ...claim(0), kind: "rule", state: "in force", by: "owner", title: "Charts stay private" };
const first: ArcAnswer = {
	goal: claim(0),
	now: claim(3),
	chapters: [chapter(0, "Charts", true), chapter(2, "Tides")],
	points: [request, rule],
};
function source(count: number, pad = 0): ArcSource {
	const items: ArcSource["items"] = Array.from({ length: count }, (_, i) => ({
		id: id(i),
		t: at,
		kind: i % 2 ? "stop" : "user",
		owner: i % 2 === 0,
		text: line(i).padEnd(pad, "x"),
	}));
	// An intervening metered entry is not Rarebit prose, but still belongs to the chapter.
	const entries = items.flatMap((item) => [
		{ id: item.id, at, tokens: 1, cost: 0 },
		{ id: String(Number(item.id) + 1), at, tokens: 9, cost: 0.25 },
	]);
	return { session: "review/1", selector: "roam-rarebit-v1", fingerprint: fingerprint(items), items, entries };
}
function record(): BuildRecord {
	return {
		startedAt: at,
		endedAt: at,
		trigger: "manual",
		state: "done",
		model: "test/faux-1",
		calls: 0,
		windows: 0,
		repairs: [],
		usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 },
	};
}

test("accepted prefixes cover disjoint native intervals; Continue yields the same chapters as the two-window core", async () => {
	const full = source(20, 22000);
	const answer = [
		{ ...first, chapters: [chapter(0, "Chart archive", true)] },
		{ goal: claim(0), now: claim(19), chapters: [chapter(10, "Signals")], points: [] },
	];
	const prompts: string[] = [];
	const checkpoints: ArcReceipt[] = [];
	const log = record();
	const result = await constructArc(
		full,
		undefined,
		log,
		async ({ model, prompt }) => {
			prompts.push(prompt);
			return { model, text: JSON.stringify(answer[prompts.length - 1]) };
		},
		undefined,
		undefined,
		1,
		(receipt) => {
			checkpoints.push(structuredClone(receipt));
		},
		0,
	);
	assert.equal(log.calls, 2);
	assert.equal(log.windows, 2);
	assert.deepEqual(
		checkpoints.map((r) => [r.asOfCount, r.asOf]),
		[
			[10, id(9)],
			[20, id(19)],
		],
	);
	assert.equal(checkpoints[0]!.fingerprint, fingerprint(full.items.slice(0, 10)));
	assert.ok(!prompts[0]!.includes(line(10)));
	assert.ok(prompts[1]!.includes(line(10)) && prompts[1]!.includes("Chart archive"));
	assert.deepEqual(
		result.chapters.map((c) => [c.n, c.firstId, c.lastId, c.tokens, c.cost]),
		[
			[1, "8", "36", 100, 2.5],
			[2, "38", "66", 100, 2.5],
		],
	);
	assert.deepEqual(result.now, claim(19));
	const resume = record();
	const continued = await constructArc(
		full,
		checkpoints[0],
		resume,
		async ({ model, prompt }) => {
			assert.equal(prompt, prompts[1]);
			return { model, text: JSON.stringify(answer[1]) };
		},
		undefined,
		undefined,
		1,
		undefined,
		0,
	);
	assert.equal(resume.calls, 1);
	assert.deepEqual(continued.chapters, result.chapters);
	assert.deepEqual(continued.points, result.points);
	assert.equal(continued.fingerprint, full.fingerprint);
});

test("closed chapters survive rewrite attempts; omitted points and original IDs survive topic changes", async () => {
	const build = (input: ArcSource, answer: ArcAnswer, prior?: ArcReceipt) =>
		constructArc(
			input,
			prior,
			record(),
			async ({ model, prompt }) => {
				if (prior) assert.ok(prompt.includes(prior.points[0]!.id));
				return { model, text: JSON.stringify(answer) };
			},
			undefined,
			undefined,
			1,
			undefined,
			0,
		);
	const before = await build(source(4), first);
	const frozen = structuredClone(before);
	const old = before.points[0]!;
	const after = await build(
		source(6),
		{
			...first,
			now: claim(5),
			chapters: [chapter(0, "Forged change"), chapter(2, "Tides"), chapter(4, "Port")],
			points: [
				{ ...request, id: old.id, state: "done", waits: undefined, ...claim(4) },
				{ ...claim(5), by: "agent", kind: "decision", state: "confirm", title: "Confirm route" },
			],
		},
		before,
	);
	assert.deepEqual(before, frozen);
	assert.deepEqual(after.chapters[0], frozen.chapters[0]);
	assert.deepEqual(
		after.chapters.map((c) => [c.label, c.closed]),
		[
			["Charts", true],
			["Tides", true],
			["Port", false],
		],
	);
	assert.ok(after.builds.at(-1)!.repairs.some((note) => note.includes("Restored closed chapter")));
	assert.deepEqual(
		after.points.map((p) => [p.id, p.state, p.needsYou]),
		[
			["K1", "done", false],
			["K2", "in force", false],
			["K3", "confirm", true],
		],
	);
	assert.equal(after.points[0]!.firstAt, old.firstAt);
	assert.deepEqual(after.points[1], before.points[1]);
	const stale = source(6);
	stale.items[0]!.text = "Changed branch";
	stale.fingerprint = fingerprint(stale.items);
	const log = record();
	await assert.rejects(
		constructArc(stale, before, log, async () => assert.fail("branch mismatch dispatched")),
		/branch changed/i,
	);
	assert.equal(log.calls, 0);
});

test("quotes must match on their own Rarebit; unsupported owner rules and fabricated evidence do not survive", () => {
	const input = source(4);
	const valid = claim(0, "keep charts private.");
	const falseQuote = claim(1, "Choose Dover.");
	const wrongId = claim(1, line(2));
	const foreign = claim(70);
	const mixed = { ...valid, cites: [...valid.cites, ...falseQuote.cites, ...foreign.cites, ...wrongId.cites] };
	const repairs: string[] = [];
	const clean = validateAnswer(
		{
			...first,
			goal: mixed,
			chapters: [
				{ ...chapter(0, "Charts"), summary: { scope: valid, bullets: [mixed, falseQuote, wrongId, foreign] } },
			],
			points: [
				{ ...rule, ...valid },
				{ ...rule, ...claim(1), title: "Agent-only rule" },
				{ ...request, ...foreign },
				{ ...request, ...falseQuote },
			],
		},
		input,
		input.items,
		undefined,
		repairs,
	);
	assert.deepEqual(clean.goal, valid);
	assert.deepEqual(clean.chapters[0]!.summary.bullets, [valid]);
	assert.deepEqual(
		clean.points.map((p) => p.cites),
		[valid.cites],
	);
	assert.ok(repairs.some((note) => note.includes("owner citation")));
});

// Roam's deliberate difference from the daemon: even an invalid answer consumes this press.
test("the worker stops at one checkpoint per press, including an invalid Continue", async () => {
	const { oneWindow } = await import("../worker.ts");
	const full = source(20, 22000);
	const loaded = {
		source: full,
		through: 66,
		origins: Object.fromEntries(full.items.map((item) => [item.id, "1"])),
		unpricedIds: new Set(["66"]),
	};
	const press = {
		through: loaded.through,
		fingerprint: full.fingerprint,
		provider: "test",
		model: "faux-1",
		revision: 0,
		requestId: "first",
		rebuild: false,
	};
	let calls = 0;
	const partial = await oneWindow(loaded, press, undefined, async ({ model, prompt }) => {
		calls++;
		assert.ok(!prompt.includes(line(10)));
		return { model, text: JSON.stringify({ ...first, chapters: [chapter(0, "Charts", true)] }) };
	});
	assert.equal(calls, 1);
	assert.equal(partial.status, "partial");
	assert.equal(partial.through, 66);
	assert.equal(partial.count, 20);
	assert.equal(partial.receipt?.asOfCount, 10);
	assert.deepEqual(partial.unpriced, []);
	assert.equal(partial.series?.buckets[0]?.[1], 100);
	const saved = structuredClone(partial);
	const next = { ...press, revision: partial.revision, requestId: "invalid" };
	await assert.rejects(
		oneWindow(loaded, next, partial.receipt, async ({ model }) => {
			calls++;
			return { model, text: "not JSON" };
		}),
	);
	assert.equal(calls, 2);
	const done = await oneWindow(
		loaded,
		{ ...next, requestId: "continue" },
		partial.receipt,
		async ({ model, prompt }) => {
			calls++;
			assert.ok(prompt.includes(line(10)));
			return {
				model,
				text: JSON.stringify({ goal: claim(0), now: claim(19), chapters: [chapter(10, "Signals")], points: [] }),
			};
		},
	);
	assert.equal(calls, 3);
	assert.equal(done.status, "done");
	assert.equal(done.receipt?.asOfCount, 20);
	assert.deepEqual(
		done.receipt?.builds.map((b) => b.calls),
		[1, 1],
	);
	assert.deepEqual(done.receipt?.chapters[0], partial.receipt?.chapters[0]);
	assert.equal(done.series?.buckets[0]?.[1], 200);
	assert.deepEqual(done.unpriced, [2]);
	assert.deepEqual(partial, saved);
});
