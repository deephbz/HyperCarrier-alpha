// The board's rule for "waits now", case by case.
import "../../../scripts/test/home.mjs";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { askDays, countOn, isZone } from "../waiting.ts";

const LATER = "Remind me later";
const PART = "Part done";
const ANSWERS = { open: [PART], later: { answer: LATER, days: 2, zone: "Europe/Berlin" } };
const now = (entry: object, said?: object) =>
	countOn(askDays({ "entry:a/x": entry, ...(said ? { "said:a/x": said } : {}) }, ANSWERS), "2026-12-27");

describe("what waits", () => {
	for (const [what, entry, said, count] of [
		["a thing to know", { kind: "found" }, undefined, 0],
		["an ask without a day or standing work", { kind: "choose" }, undefined, 0],
		["a day more than a week away", { kind: "choose", by: "2027-01-04" }, undefined, 0],
		["a day a week away", { kind: "choose", by: "2027-01-03" }, undefined, 1],
		["a day that passed", { kind: "do", by: "2026-12-20" }, undefined, 1],
		["its own first day, not come", { kind: "do", by: "2026-12-29", from: "2026-12-28" }, undefined, 0],
		["its own first day, come", { kind: "do", by: "2027-06-01", from: "2026-12-27" }, undefined, 1],
		["work standing still", { kind: "choose", stalls: "the move" }, undefined, 1],
		["an answer", { kind: "choose", stalls: "the move" }, { option: "Yes" }, 0],
		["words without an answer", { kind: "choose", stalls: "the move" }, { words: "why?" }, 1],
		["a part done", { kind: "do", stalls: "the move" }, { option: PART }, 1],
		["later, today", { kind: "do", stalls: "x" }, { option: LATER, at: "2026-12-27T01:00:00Z" }, 0],
		["later, two days ago", { kind: "do", stalls: "x" }, { option: LATER, at: "2026-12-25T01:00:00Z" }, 1],
		["later, due tomorrow", { kind: "do", by: "2026-12-28" }, { option: LATER, at: "2026-12-27T01:00:00Z" }, 1],
		["later, no day", { kind: "do", from: "2026-12-01" }, { option: LATER, at: "2026-12-01T01:00:00Z" }, 0],
	] as const)
		it(what, () => assert.equal(now(entry, said), count));

	it("an ask may stand under x:entry:, answered under said: all the same", () => {
		const state = { "x:entry:a/x": { kind: "do", stalls: "x" }, "x:entry:a/y": { kind: "do", stalls: "x" }, "said:a/y": { option: "Yes" }, "y:entry:a/z": { kind: "do", stalls: "x" } };
		assert.equal(countOn(askDays(state, ANSWERS), "2026-12-27"), 1);
	});

	it("a zone is one the calendar knows", () => {
		assert.deepEqual(["Asia/Tokyo", "Tokyo"].map(isZone), [true, false]);
	});

	it("without the board's words, every answer closes", () => {
		const state = { "entry:a": { kind: "do", stalls: "x" }, "said:a": { option: LATER, at: "2026-12-01T00:00:00Z" } };
		assert.deepEqual(askDays(state, {}), []);
	});

	it("a state of other shapes counts nothing", () => {
		assert.deepEqual(
			askDays({ "entry:a": null, "entry:b": 3, "entry:c": [], "lane:a": { kind: "do", by: "2026-01-01" } }, {}),
			[],
		);
	});
});
