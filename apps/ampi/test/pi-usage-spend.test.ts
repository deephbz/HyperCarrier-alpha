import "./bound.ts";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { materialize } from "../src/pi/derive-worker.ts";

// A Pi Session's spend is what Pi's own Session total counts (Pi agent-session getSessionStats): assistant messages,
// standalone `usage` entries (a converted durable compaction writes kind `durable.compaction`), and compaction and
// branch summaries that store the usage of their summary call. The working set once summed assistant messages only.

const iso = (t: number) => new Date(t).toISOString();
const T = Date.parse("2026-12-01T00:00:00Z");
const usage = (cost: number) => ({ input: 10, output: 20, cacheRead: 30, cacheWrite: 0, totalTokens: 60, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: cost } });

test("Pi spend: standalone usage entries and summary usage count toward the Session's cost, as Pi's total does", async (t) => {
	const dir = mkdtempSync(join(tmpdir(), "ampi-usage-spend-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const file = join(dir, "s.jsonl");
	const lines = [
		{ type: "session", version: 3, id: crypto.randomUUID(), timestamp: iso(T), cwd: "/synthetic/usage" },
		{ type: "message", id: "u1", parentId: null, timestamp: iso(T + 1000), message: { role: "user", content: [{ type: "text", text: "hello" }], timestamp: T + 1000 } },
		{ type: "message", id: "a1", parentId: "u1", timestamp: iso(T + 2000), message: { role: "assistant", content: [{ type: "text", text: "hi" }], provider: "synthetic", model: "m", usage: usage(1), stopReason: "stop", timestamp: T + 2000 } },
		{ type: "usage", id: "g1", parentId: "a1", timestamp: iso(T + 3000), kind: "durable.compaction", provider: "synthetic", model: "m", usage: usage(0.25) },
		{ type: "compaction", id: "c1", parentId: "g1", timestamp: iso(T + 4000), summary: "earlier work", firstKeptEntryId: "a1", tokensBefore: 100, usage: usage(0.125) },
		{ type: "message", id: "u2", parentId: "c1", timestamp: iso(T + 5000), message: { role: "user", content: [{ type: "text", text: "again" }], timestamp: T + 5000 } },
	];
	writeFileSync(file, lines.map((line) => JSON.stringify(line) + "\n").join(""));
	const derived = await materialize({ host: "synthetic", cacheDir: join(dir, "cache"), file, path: "s.jsonl" });
	assert.ok(derived, "the Session was not derived");
	assert.equal(derived.cost, 1.375, "Session cost is not Pi's total (assistant 1 + usage entry 0.25 + compaction 0.125)");
	assert.equal(derived.priced, true);
	const lane = derived.timeline.buckets.reduce((sum, b) => sum + b[2], 0);
	assert.equal(lane, 1.375, "the Timeline lane does not count the same spend");
	// The context size still comes from the last assistant reply only, and a compaction makes it unknown.
	assert.equal(derived.contextTokens, undefined);
});
