// Evidence cues must survive partial usage and forks without turning text into decisions or verified outcomes.
import assert from "node:assert/strict";
import test from "node:test";
import { INPUT_ENTRY } from "@earendil-works/pi-roam/v1/harness";
import type { EntryRecord } from "@earendil-works/pi-roam/v1/web";
import { type EvidenceTarget, project } from "../projection.ts";
import { accounting, matches, quote, question, rarebit, requestLine } from "../assessment.ts";

const target = { session: "s", conversation: "3" } as EvidenceTarget;
function input(id: number, kind: string, text: string) {
	return project(target, {
		id,
		conversationId: 1,
		kind: INPUT_ENTRY,
		data: { author: { kind, name: kind } },
		model: [
			{
				role: "user",
				timestamp: 100 * id,
				content: [
					{ type: "text", text: "sender" },
					{ type: "text", text },
				],
			},
		],
	} as unknown as EntryRecord);
}
function reply(id: number, stopReason: string, text: string, usage?: unknown) {
	return project(target, {
		id,
		conversationId: 3,
		kind: "pi.assistant",
		model: [{ role: "assistant", timestamp: 100 * id, stopReason, usage, content: [{ type: "text", text }] }],
	} as unknown as EntryRecord);
}

test("direct wording belongs to the stopped endpoint, not a person, relay or continuation", () => {
	const ask = "Please confirm this change?";
	const person = input(1, "person", ask),
		relay = input(2, "agent", ask),
		step = reply(3, "toolUse", ask),
		end = reply(4, "stop", ask);
	assert.equal(question(person), true);
	assert.equal(question(relay), false);
	for (const row of [person, relay, step]) assert.equal(requestLine(row), undefined);
	assert.deepEqual([person, relay, step, end].filter(rarebit), [person, step, end]);
	assert.equal(requestLine(end), ask);
	assert.equal(requestLine(reply(5, "length", "cut")), undefined);
});

test("page accounting counts silent tool calls and never adds cache subsets twice", () => {
	const report = "Verification: ran four checks";
	const stats = accounting([
		input(1, "person", "Review"),
		reply(2, "toolUse", "", {
			input: 3,
			output: 4,
			cacheRead: 5,
			cacheWrite: 6,
			reasoning: 2,
			totalTokens: 18,
		}),
		reply(3, "stop", report),
	]);
	assert.deepEqual(stats, { start: 100, end: 300, tokens: 18, missing: 1 });
});

test("local search and copy cite one exact occurrence, never tool output or a stitched selection", () => {
	const row = input(1, "person", "First line\nSecond line");
	assert.ok(matches(row, "SECOND"));
	assert.equal(quote(row, "First Second"), undefined);
	assert.equal(quote(row, "Second line"), "Second line\n\n— Session s · conversation 1 · entry #1 · via 3");
	const tool = project(target, {
		id: 2,
		conversationId: 3,
		kind: "pi.tool-result",
		model: [{ role: "toolResult", toolName: "read", content: [{ type: "text", text: "hidden" }] }],
	} as unknown as EntryRecord);
	assert.equal(matches(tool, "hidden"), false);
	assert.equal(quote(tool, "hidden"), undefined);
});
