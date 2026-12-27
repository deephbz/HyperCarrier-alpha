// Regression checks for fork attribution, Rarebit boundaries and sparse historical windows.
import assert from "node:assert/strict";
import test from "node:test";
import { inputDraft } from "@earendil-works/pi-roam/v1/harness";
import type { EntryRecord } from "@earendil-works/pi-roam/v1/web";
import { type EvidenceTarget, project } from "../projection.ts";
import { historical, query } from "../reader.ts";

const target = { session: "sample", conversation: "2" } as EvidenceTarget;
function record(id: number, kind: string, message: unknown, data?: unknown) {
	return { id, conversationId: 1, kind, model: [message], data } as unknown as EntryRecord;
}

test("a fork preserves the writer and literal user text without sender, digest or mention expansions", () => {
	const draft = inputDraft(
		{ kind: "conversation", name: "peer", conversation: target.conversation },
		"<sender>literal</sender>",
		[{ mention: {} as never, content: [{ type: "text", text: "expanded" }] }],
		undefined,
		{ messages: 1, text: "digest" },
	);
	const row = project(
		target,
		record(7, draft.entry.kind, { role: "user", content: draft.content }, draft.entry.data),
	);
	assert.deepEqual(row.source, { ...target, origin: 1, entry: 7 });
	assert.equal(row.prose, "<sender>literal</sender>");
	assert.equal(row.role, "user");
	assert.match(row.label, /peer/);
});

test("Prose includes only selected occurrences, never context summaries, hidden thoughts, errors or tool-only turns", () => {
	const user = { role: "user", content: "same" };
	const answer = (id: number, stopReason: string, text: string) =>
		record(id, "pi.assistant", {
			role: "assistant",
			stopReason,
			content: [{ type: "thinking", thinking: "private" }, { type: "text", text }, { type: "toolCall" }],
		});
	const timeline = [
		answer(1, "toolUse", "partial"),
		record(2, "pi.user", user),
		record(3, "pi.compaction", user),
		answer(4, "error", "failed"),
		answer(5, "toolUse", " "),
		answer(6, "stop", "answer"),
		record(7, "pi.user", user),
	].map((entry) => project(target, entry));
	const selected = timeline.filter((row) => row.role);
	assert.deepEqual(selected.map(row => row.source.entry), [1, 2, 6, 7]);
	assert.deepEqual(
		selected.map((row) => row.prose),
		["partial", "same", "answer", "same"],
	);
});

test("inclusive sparse pages advance without duplicate anchors and reject an unrelated page", () => {
	const items = [3, 12, 22].map((id) => record(id, "pi.user", { role: "user", content: "input" }));
	const anchor = items[2]!.id;
	const page = { items, more: false };
	assert.equal(query("older", anchor).maxEntry, anchor);
	assert.ok(query("newer", anchor).limit <= 100);
	const older = historical(target, page, "older", anchor);
	assert.deepEqual(
		older?.rows.map((row) => row.source.entry),
		[3, 12],
	);
	assert.equal(older?.earlier, false);
	assert.deepEqual(
		historical(target, page, "newer", items[0]!.id)?.rows.map((row) => row.source.entry),
		[12, 22],
	);
	assert.equal(historical(target, page, "newer", anchor), undefined);
});
