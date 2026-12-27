// The clock's arithmetic: one delivery for the latest time owed, whatever passed meanwhile.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { keptNow, owed, problem } from "../clock.ts";
import type { Wake } from "../config.ts";

/** A time of January 2027 in Berlin. */
const at = (day: number, hour: number, minute = 0) => Date.UTC(2027, 0, day, hour - 1, minute);
const MINUTE = 60_000;

describe("an interval", () => {
	const wake: Wake = { every: "30m", prompt: "p" };
	const start = at(4, 9);
	const kept = keptNow(wake, undefined, start);
	it("owes nothing before its first interval ends", () => {
		assert.equal(owed(wake, kept, start + 29 * MINUTE), undefined);
	});
	it("owes one time, the latest, after many passed; then nothing until the next", () => {
		const late = start + 8 * 60 * MINUTE + 7 * MINUTE;
		const time = owed(wake, kept, late);
		assert.equal(time, start + 8 * 60 * MINUTE);
		const rang = { ...kept, delivered: time! };
		assert.equal(owed(wake, rang, late), undefined);
		assert.equal(owed(wake, rang, start + 8.5 * 60 * MINUTE), start + 8.5 * 60 * MINUTE);
	});
	it("keeps its start over a restart and a new prompt, and starts anew with a new interval", () => {
		assert.equal(keptNow({ ...wake, prompt: "q" }, kept, start + MINUTE), kept);
		assert.equal(keptNow({ every: "1h", prompt: "p" }, kept, start + MINUTE).since, start + MINUTE);
	});
});

describe("times of the day", () => {
	const wake: Wake = { at: ["18:00", "08:30"], zone: "Europe/Berlin", days: ["mon", "fri"], prompt: "p" };
	const monday = 4;
	const kept = keptNow(wake, undefined, at(monday, 7));
	it("rings at each time of its days only", () => {
		assert.equal(owed(wake, kept, at(monday, 8, 29)), undefined);
		assert.equal(owed(wake, kept, at(monday, 8, 30)), at(monday, 8, 30));
		assert.equal(owed(wake, { ...kept, delivered: at(monday, 18) }, at(monday + 1, 9)), undefined);
	});
	it("owes the latest after days asleep", () => {
		assert.equal(owed(wake, kept, at(monday + 6, 12)), at(monday + 4, 18));
	});
	it("does not owe what passed before it was set", () => {
		assert.equal(owed(wake, keptNow(wake, undefined, at(monday, 12)), at(monday, 13)), undefined);
	});
});

describe("a time zone", () => {
	it("keeps the wall time over a change of the clocks", () => {
		const wake: Wake = { at: ["07:30"], zone: "Europe/London", prompt: "p" };
		const kept = { schedule: "", since: 0, delivered: 0 };
		assert.equal(owed(wake, kept, Date.UTC(2027, 2, 27, 12)), Date.UTC(2027, 2, 27, 7, 30));
		assert.equal(owed(wake, kept, Date.UTC(2027, 2, 28, 12)), Date.UTC(2027, 2, 28, 6, 30));
	});
	it("names what can never ring", () => {
		assert.equal(problem({ at: ["07:30"], zone: "Asia/Nowhere", prompt: "p" }), "no such time zone");
		assert.equal(problem({ once: "2027-13-01T00:00Z", prompt: "p" }), "no such date");
		assert.equal(problem({ at: ["07:30"], zone: "Europe/Berlin", prompt: "p" }), undefined);
	});
});

describe("once", () => {
	const wake: Wake = { once: "2027-01-04T15:00:00+01:00", prompt: "p" };
	const time = Date.parse(wake.once);
	it("rings once, also when it was first read after its time", () => {
		const kept = keptNow(wake, undefined, time + MINUTE);
		assert.equal(owed(wake, kept, time - 1), undefined);
		assert.equal(owed(wake, kept, time + MINUTE), time);
		assert.equal(owed(wake, { ...kept, delivered: time }, time + 9 * MINUTE), undefined);
	});
});
