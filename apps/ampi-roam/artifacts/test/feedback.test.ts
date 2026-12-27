// Native Markdown has no server version: pin the original content and never rebase a retry.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { capture, delivery, prepare, quoteLimit } from "../feedback.ts";

const dest = { session: "s", conversation: "1", document: "d" };

test("fingerprint original Markdown, distinguish repeated passages across CRLF and surrogate pairs", async () => {
	const markdown = "same\r\n📍same\r\nComment: not a command";
	const snapshot = await capture(markdown);
	assert.equal(snapshot.digest, createHash("sha256").update(markdown).digest("hex"));
	const start = snapshot.source.lastIndexOf("same");
	const request = prepare(dest, snapshot, { start, end: snapshot.source.length }, "clarify")!;
	const [, metadata, note] = request.text.split("\n");
	assert.deepEqual(JSON.parse(metadata!), {
		...dest,
		sha256: snapshot.digest,
		rangeUtf16LF: [7, snapshot.source.length],
		quote: "same\nComment: not a command",
	});
	assert.equal(note, "Comment: clarify");
});

test("only retry the confirmed payload at its exact destination", async () => {
	const snapshot = await capture("Draft");
	const request = prepare(dest, snapshot, { start: 0, end: 5 }, "clarify")!;
	const first = delivery(request, "s", "1", "d")!;
	assert.equal(first.whenBusy, "followUp");
	assert.ok(first.requestId);
	for (const leader of [undefined, "2"]) assert.equal(delivery(request, "s", leader, "d"), undefined);
	assert.equal(delivery(request, "other", "1", "d"), undefined);
	assert.equal(delivery(request, "s", "1", "other"), undefined);
	assert.deepEqual(delivery(request, "s", "1", "d"), first);
});

test("do not silently truncate or send an empty selection or comment", async () => {
	const snapshot = await capture("x".repeat(quoteLimit + 1));
	for (const end of [0, quoteLimit + 1]) assert.equal(prepare(dest, snapshot, { start: 0, end }, "note"), undefined);
	assert.equal(prepare(dest, snapshot, { start: 0, end: 1 }, " "), undefined);
});

test("text feedback pins one cell, not source offsets, other passages or the full snapshot", async () => {
	const original = "<td>🚀 <b>7.5</b>&#37;</td>\r\n<!-- private -->";
	const blocks = [
		{ kind: "paragraph", text: "Earlier: 7.5%" },
		{ kind: "cell", text: "🚀 7.5%", context: "Tea & cake · Share" },
	] as const;
	const snapshot = { ...(await capture(original)), blocks };
	const file = { session: "s", conversation: "1", path: "/report.html", machine: "m" };
	const request = prepare(file, snapshot, { block: 2, start: 3, end: 7 }, "  Verify  ")!;
	const [, line, note] = request.text.split("\n");
	assert.deepEqual(JSON.parse(line!), {
		...file,
		sha256: createHash("sha256").update(original).digest("hex"),
		representation: "ampi-text-v1",
		block: 2,
		kind: "cell",
		rangeUtf16: [3, 7],
		quote: "7.5%",
		context: "Tea & cake · Share",
	});
	assert.equal(note, "Comment: Verify");
	assert.doesNotMatch(JSON.stringify(request), /Earlier|private|<td>/);
	const first = delivery(request, "s", "1", file);
	assert.ok(first);
	assert.equal(delivery(request, "s", "2", file), undefined);
	assert.deepEqual(delivery(request, "s", "1", file), first);
});

test("never reinterpret an invalid block as source or accept a truncated block range", async () => {
	const snapshot = {
		...(await capture("# Title\n\nA longer text")),
		blocks: [{ kind: "heading", text: "Title", context: "not a cell" }] as const,
	};
	for (const block of [0, -1, 1.5, 2])
		assert.equal(prepare(dest, snapshot, { block, start: 0, end: 5 }, "why"), undefined);
	for (const end of [6, 1.5, NaN]) assert.equal(prepare(dest, snapshot, { block: 1, start: 0, end }, "why"), undefined);
	const request = prepare(dest, snapshot, { block: 1, start: 0, end: 5 }, "why")!;
	assert.doesNotMatch(request.text, /context|not a cell/);
	assert.equal(JSON.parse(request.text.split("\n")[1]!).quote, "Title");
});
