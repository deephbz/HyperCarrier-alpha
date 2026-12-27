// Purpose: independent oracles for the return-to-desk Timeline model (rows, totals, brush, window).
// Scope: pure functions only. Every expected value is ported from the original AmPi tests
// (apps/ampi/test/timeline-{rows,totals,range,window}.test.ts), not read from this implementation.
// Roam adaptation: metrics buckets are hourly, so the totals fixture uses a 60-minute bucket with the
// original proportions (a lead that starts one third into its first bucket).
import assert from "node:assert/strict";
import { test } from "node:test";
import { brushRange, MIN_SPAN, type TimeRange } from "../fleet.ts";
import {
	anchorAt,
	groupSessions,
	orderGroups,
	scrollFor,
	timelineRows,
	type Group,
	type RowSession,
} from "../fleet.ts";
import { drawnSpan, laneTotal, mergeBuckets, type Bucket, type Unit } from "../fleet.ts";
import { nextTimelineWindow, timelineWindow, windowRange, type TimelineWindow } from "../fleet.ts";

type S = RowSession & { live: boolean; needs?: boolean; fresh?: boolean };
const s = (ref: string, start: number, end: number, extra: Partial<S> = {}): S => ({
	ref,
	host: "devbox",
	start,
	end,
	live: false,
	...extra,
});
// Interleaved activity: Team alpha (lead started after one Worker, one Worker closed), Team beta (lead out
// of range), solo Sessions between them, and Team alpha's name reused in another place.
const fleet: S[] = [
	s("solo-1", 10, 20),
	s("a-w1", 12, 40, { team: "alpha", role: "worker" }),
	s("b-w1", 14, 30, { team: "beta", role: "worker" }),
	s("a-lead", 15, 50, { team: "alpha", role: "lead", live: true }),
	s("solo-2", 16, 60),
	s("a-w2", 18, 25, { team: "alpha", role: "worker" }),
	s("b-lead", 1, 5, { team: "beta", role: "lead" }),
	s("b-w2", 22, 45, { team: "beta", role: "worker", needs: true }),
	s("other-a", 11, 30, { host: "other", team: "alpha", role: "lead" }),
];
const rank = (g: Group<S>) => Math.max(0, ...g.members.map((m) => (m.needs ? 2 : m.fresh ? 1 : 0)));
const shown = (m: S) => m.live || (m.end >= 10 && m.start <= 100);
const ordered = (focus?: string, list = fleet) => orderGroups(groupSessions(list.map((m) => ({ ...m }))), rank, focus);
const rows = (merged: boolean, focus?: string) => timelineRows(ordered(focus), merged, shown).map((r) => r.key);

test("one lane per Team or solo Session; separated mode lists members together, lead first, in the merged order", () => {
	assert.deepEqual(rows(true), [
		"team:devbox/beta@1",
		"solo-1",
		"team:other/alpha@11",
		"team:devbox/alpha@15",
		"solo-2",
	]);
	// beta needs you, so it leads; its lead is out of range and stays out of the expanded rows.
	assert.deepEqual(rows(false), ["b-w1", "b-w2", "solo-1", "other-a", "a-lead", "a-w1", "a-w2", "solo-2"]);
});

test("group order: focus, then needs you, then new answer, then earliest start, then key", () => {
	const list = [s("late", 30, 40), s("early", 5, 9), s("new", 50, 60, { fresh: true }), s("ask", 70, 80, { needs: true })];
	const keys = (focus?: string) => ordered(focus, list).map((g) => g.key);
	assert.deepEqual(keys(), ["ask", "new", "early", "late"]);
	assert.deepEqual(keys("late"), ["late", "ask", "new", "early"]);
	// Equal starts fall back to the key, so the order is total.
	assert.deepEqual(
		ordered(undefined, [s("b", 1, 2), s("a", 1, 2)]).map((g) => g.key),
		["a", "b"],
	);
});

test("merge or separate changes rows only inside Team groups", () => {
	const groupsOf = (merged: boolean) => [...new Set(timelineRows(ordered(), merged, shown).map((r) => r.group.key))];
	assert.deepEqual(groupsOf(false), groupsOf(true));
	const solo = (merged: boolean) =>
		timelineRows(ordered(), merged, shown)
			.filter((r) => !r.group.team)
			.map((r) => r.key);
	assert.deepEqual(solo(false), solo(true));
});

test("focus moves the whole group, not one member", () => {
	assert.deepEqual(rows(false, "a-w2").slice(0, 3), ["a-lead", "a-w1", "a-w2"]);
	assert.equal(rows(true, "a-w2")[0], "team:devbox/alpha@15");
});

test("a merged Team lane opens its lead and carries every member; without a present lead it targets its first member", () => {
	const merged = timelineRows(ordered(), true, shown);
	const alpha = merged.find((r) => r.key === "team:devbox/alpha@15");
	assert.ok(alpha);
	assert.equal(alpha.target.ref, "a-lead");
	assert.equal(alpha.team, true);
	assert.deepEqual(
		alpha.members.map((m) => m.ref),
		["a-lead", "a-w1", "a-w2"],
	);
	const noLead = timelineRows(groupSessions(fleet.filter((m) => m.ref !== "b-lead").map((m) => ({ ...m }))), true, shown).find(
		(r) => r.key === "team:devbox/beta@14",
	);
	assert.ok(noLead);
	assert.equal(noLead.target.ref, "b-w1");
});

test("separated members carry their place in the group so the shared rule can be drawn", () => {
	const separate = timelineRows(ordered(), false, shown);
	const place = (ref: string) => separate.find((r) => r.key === ref)?.position;
	assert.deepEqual(["a-lead", "a-w1", "a-w2"].map(place), ["first", "middle", "last"]);
	assert.equal(place("other-a"), "only");
	assert.equal(place("solo-1"), undefined);
});

test("the group at the top of the viewport keeps its offset across a merge/separate toggle", () => {
	for (const ROW of [56, 32]) {
		const groups = ordered();
		const separate = timelineRows(groups, false, shown);
		const merged = timelineRows(groups, true, shown);
		// Scrolled 10 px into a-w1, the second row of Team alpha.
		const top = separate.findIndex((r) => r.key === "a-w1") * ROW + 10;
		const anchor = anchorAt(separate, top, ROW);
		assert.deepEqual(anchor, { group: "team:devbox/alpha@15", row: 1, px: 10 });
		// Merged, alpha has one row: the place clamps to it. Expanding again restores the group's first row.
		const mergedTop = scrollFor(merged, anchor, ROW);
		assert.equal(mergedTop, merged.findIndex((r) => r.key === "team:devbox/alpha@15") * ROW + 10);
		const back = anchorAt(merged, mergedTop!, ROW);
		assert.ok(back);
		assert.equal(scrollFor(separate, back, ROW), separate.findIndex((r) => r.key === "a-lead") * ROW + 10);
		assert.equal(scrollFor(merged, { group: "gone", row: 0, px: 0 }, ROW), undefined);
	}
});

test("a reused Team name stays two groups: each lead starts a lifetime, a member joins the latest earlier lead", () => {
	const reused: S[] = [
		s("x-lead-1", 10, 30, { team: "x", role: "lead" }),
		s("x-w-early", 8, 20, { team: "x", role: "worker" }),
		s("x-w-1", 12, 28, { team: "x", role: "worker" }),
		s("x-lead-2", 40, 60, { team: "x", role: "lead" }),
		s("x-w-2", 42, 55, { team: "x", role: "worker" }),
	];
	assert.deepEqual(
		groupSessions(reused).map((g) => [g.key, g.members.map((m) => m.ref)]),
		[
			["team:devbox/x@10", ["x-lead-1", "x-w-early", "x-w-1"]],
			["team:devbox/x@40", ["x-lead-2", "x-w-2"]],
		],
	);
});

// Totals. B is Roam's hourly metrics bucket; proportions match the original 15-minute fixture.
const B = 3_600_000;
const at = (i: number) => 1_000 * B + i * B;
const lead = {
	start: at(0) + B / 3,
	end: at(3) + (2 * B) / 3,
	buckets: [
		[at(0), 1000, 0.1],
		[at(1), 2000, 0.2],
		[at(3), 4000, 0.4],
	] as Bucket[],
};
const worker = {
	start: at(1),
	end: at(2) + 60_000,
	buckets: [
		[at(1), 300, 0.03],
		[at(2), 500, 0.05],
	] as Bucket[],
};
const sum = (buckets: Bucket[], unit: Unit, from = -Infinity, to = Infinity) =>
	buckets.filter((b) => b[0] >= from && b[0] < to).reduce((n, b) => n + b[unit], 0);
const team = { start: lead.start, end: lead.end, buckets: mergeBuckets([lead, worker]) };
const close = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-9, `${a} != ${b}`);

test("a merged Team lane sums its members per bucket, in time order, without changing them", () => {
	const before = JSON.stringify([lead.buckets, worker.buckets]);
	assert.deepEqual(mergeBuckets([worker, lead]).map((b) => [b[0], b[1]]), [
		[at(0), 1000],
		[at(1), 2300],
		[at(2), 500],
		[at(3), 4000],
	]);
	close(mergeBuckets([lead, worker])[1]![2], 0.23);
	assert.equal(JSON.stringify([lead.buckets, worker.buckets]), before);
});

test("lane totals equal fixture sums over the full range, in tokens and dollars", () => {
	const range: [number, number] = [at(-4), at(8)];
	for (const unit of [1, 2] as const) {
		for (const lane of [lead, worker]) close(laneTotal(lane.buckets, lane, range, B, unit), sum(lane.buckets, unit));
		close(laneTotal(team.buckets, team, range, B, unit), sum(lead.buckets, unit) + sum(worker.buckets, unit));
	}
	assert.equal(laneTotal(team.buckets, team, range, B, 1), 7800);
});

test("a brushed range on bucket edges gives exact bucket sums", () => {
	const range: [number, number] = [at(1), at(3)];
	for (const unit of [1, 2] as const) {
		for (const lane of [lead, worker])
			close(laneTotal(lane.buckets, lane, range, B, unit), sum(lane.buckets, unit, ...range));
		close(
			laneTotal(team.buckets, team, range, B, unit),
			sum(lead.buckets, unit, ...range) + sum(worker.buckets, unit, ...range),
		);
	}
	assert.equal(laneTotal(team.buckets, team, range, B, 1), 2800);
	// Merged and separated lanes total the same over any edge range: the header grand total cannot move on a toggle.
	for (let from = -1; from < 5; from++)
		for (let to = from + 1; to < 6; to++) {
			const r: [number, number] = [at(from), at(to)];
			close(
				laneTotal(team.buckets, team, r, B, 1),
				laneTotal(lead.buckets, lead, r, B, 1) + laneTotal(worker.buckets, worker, r, B, 1),
			);
		}
});

test("the total is the drawn area: an edge bucket counts in proportion to its drawn span inside the range", () => {
	// The lead draws its first bucket for two thirds of the hour; a range covering the last third counts half.
	assert.deepEqual(drawnSpan(lead.buckets[0]!, lead, B), [lead.start, at(1)]);
	close(laneTotal(lead.buckets, lead, [at(0) + (2 * B) / 3, at(1)], B, 1), 500);
	// The last bucket is drawn up to the lead's last entry.
	assert.deepEqual(drawnSpan(lead.buckets[2]!, lead, B), [at(3), lead.end]);
	close(laneTotal(lead.buckets, lead, [at(3), at(3) + B / 3], B, 1), 2000);
	assert.equal(laneTotal(lead.buckets, lead, [at(5), at(6)], B, 2), 0);
	// Splitting a range anywhere conserves the total: nothing is counted twice or lost under the brush.
	const whole = laneTotal(lead.buckets, lead, [at(0), at(4)], B, 1);
	for (const cut of [at(0) + 1234, at(1), at(1) + B / 7, at(3) + 5])
		close(laneTotal(lead.buckets, lead, [at(0), cut], B, 1) + laneTotal(lead.buckets, lead, [cut, at(4)], B, 1), whole);
	// A lane with a single instant of life still draws (at least one second) and keeps its whole bucket.
	const blip = { start: at(2) + 5, end: at(2) + 5, buckets: [[at(2), 70, 0.7]] as Bucket[] };
	close(laneTotal(blip.buckets, blip, [at(2), at(3)], B, 1), 70);
});

// Brush: pure arithmetic over the full domain, so a drag needs no round trip.
const minute = MIN_SPAN;
const bounds: TimeRange = [0, 120 * minute];
const initial: TimeRange = [30 * minute, 60 * minute];

test("the brush pans the same span and clamps at both domain edges", () => {
	assert.equal(MIN_SPAN, 3_600_000); // Deviation from the original minute: Roam buckets are hourly.
	assert.deepEqual(brushRange("pan", initial, 40 * minute, 50 * minute, bounds), [40 * minute, 70 * minute]);
	assert.deepEqual(brushRange("pan", initial, 40 * minute, -100 * minute, bounds), [0, 30 * minute]);
	assert.deepEqual(brushRange("pan", initial, 40 * minute, 200 * minute, bounds), [90 * minute, 120 * minute]);
});

test("brush handles cannot cross or reduce the range below one minute", () => {
	assert.deepEqual(brushRange("start", initial, 0, 90 * minute, bounds), [59 * minute, 60 * minute]);
	assert.deepEqual(brushRange("end", initial, 0, -10 * minute, bounds), [30 * minute, 31 * minute]);
	assert.deepEqual(brushRange("start", initial, 0, -10 * minute, bounds), [0, 60 * minute]);
	assert.deepEqual(brushRange("end", initial, 0, 200 * minute, bounds), [30 * minute, 120 * minute]);
});

test("brush selection works in either direction, including tiny and out-of-domain drags", () => {
	assert.deepEqual(brushRange("select", initial, 20 * minute, 40 * minute, bounds), [20 * minute, 40 * minute]);
	assert.deepEqual(brushRange("select", initial, 40 * minute, 20 * minute, bounds), [20 * minute, 40 * minute]);
	assert.deepEqual(brushRange("select", initial, 40 * minute, 40 * minute + 1, bounds), [40 * minute, 41 * minute]);
	assert.deepEqual(brushRange("select", initial, 110 * minute, 121 * minute, bounds), [109 * minute, 120 * minute]);
});

test("the window button cycles 96/48/24/12 hours and Custom returns to 96", () => {
	let current: TimelineWindow = 96;
	for (const expected of [48, 24, 12, 96]) {
		current = nextTimelineWindow(current);
		assert.equal(current, expected);
	}
	assert.equal(nextTimelineWindow("Custom"), 96);
});

test("the window derives from the range and never exceeds the 96-hour scope the metrics keep", () => {
	const now = 1_000_000_000;
	for (const hours of [96, 48, 24, 12] as const) {
		const range = windowRange(hours, now);
		assert.equal(range[1], now);
		assert.equal(range[1] - range[0], hours * 3_600_000);
		assert.equal(timelineWindow(...range), hours);
	}
	assert.equal(timelineWindow(), 96);
	assert.equal(timelineWindow(now - 12345, now), "Custom");
	assert.deepEqual(windowRange(120, now), windowRange(96, now));
});
