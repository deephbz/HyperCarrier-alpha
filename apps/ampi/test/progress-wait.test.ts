import "./bound.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { hugeFeedReady, waitForPhase, waitForProgress } from "./resize-edges-fixture.ts";

test("readiness accepts progress beyond one total-time budget", async () => {
	let now = 0, count = 0;
	const value = await waitForProgress(
		async () => ({ count: count += 400, indexing: false }),
		(state) => `${state?.count}:${state?.indexing}`,
		(state): state is { count: number; indexing: boolean } => !!state && state.count >= 1000,
		{ budgetMs: 50_000, intervalMs: 30_000, now: () => now, sleep: async (ms) => { now += ms; } },
	);
	assert.equal(now, 60_000, "a fixed 50s deadline would fail while progress continues");
	assert.equal(value.count, 1200);
});

test("a later readiness phase gets its own budget after progress extends startup", async () => {
	let now = 0, count = 0, transcriptPolls = 0;
	await waitForProgress(
		async () => ({ count: count += 400, indexing: false }),
		(state) => `${state?.count}:${state?.indexing}`,
		(state): state is { count: number; indexing: boolean } => !!state && state.count >= 1000,
		{ budgetMs: 50_000, intervalMs: 30_000, now: () => now, sleep: async (ms) => { now += ms; } },
	);
	const transcript = await waitForPhase("lead transcript", async () => {
		transcriptPolls++;
		return { ready: true };
	}, { budgetMs: 50_000, now: () => now, sleep: async (ms) => { now += ms; } });
	assert.equal(now, 60_000);
	assert.equal(transcriptPolls, 1, "the transcript phase must poll after feed progress passes 50 seconds");
	assert.equal(transcript.ready, true);
});

test("huge readiness waits for every fixture Session, not the stress count", () => {
	// Observed on a 96-stress hub: the feed listed 97 of its 112 Sessions with `indexing` clear, and the 1,200-entry
	// content Session arrived last. Each late row sorted in above sidebar row 90 and moved it.
	const expected = [...Array.from({ length: 96 }, (_, n) => `pi:stress-${n}`), ...Array.from({ length: 15 }, (_, n) => `pi:sess-base-${n}`), "pi:sess-content-huge"];
	const feed = (ids: readonly string[], indexing?: true) => ({ threads: Object.fromEntries(ids.map((id) => [id, {}])), ...(indexing ? { indexing } : {}) });
	assert.equal(hugeFeedReady(feed(expected.slice(0, 97)), expected), false, "97 of 112 Sessions is not the fixture");
	assert.equal(hugeFeedReady(feed(expected.slice(0, -1)), expected), false, "the content Session is still missing");
	assert.equal(hugeFeedReady(feed(expected, true), expected), false, "the working set has not initialized");
	assert.equal(hugeFeedReady(feed([...expected, "pi:sess-late"]), expected), true, "a Session written after startup is not required");
	assert.equal(hugeFeedReady(feed(expected), expected), true);
});
