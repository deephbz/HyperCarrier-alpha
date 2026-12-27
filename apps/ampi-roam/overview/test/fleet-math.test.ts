// The original Timeline's row, total, brush and window oracles (apps/ampi/test/timeline-*.test.ts) against the port,
// plus the Roam adapter and address. Only the brush minimum differs: one hourly bucket, written in MIN_SPAN units.
import assert from "node:assert/strict";
import { test } from "node:test";
import { epochOf, type RolePlaceRow } from "@earendil-works/pi-roam/v1";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import type { MetricBucket } from "../../metrics/contract.ts";
import {
	anchorAt, attentionRank, brushRange, type Bucket, fleetSessions, formatTimeline, groupSessions, laneTotal, mergeBuckets,
	MIN_SPAN, nearest, nextTimelineWindow, orderGroups, parseTimeline, scrollFor, shortTick, timelineRows, timelineWindow,
	type Group, type RowSession, type TimelineWindow, type TimeRange, type Unit, windowRange,
} from "../fleet.ts";

type S = RowSession & { live: boolean; needs?: boolean };
const s = (ref: string, start: number, end: number, extra: Partial<S> = {}): S => ({ ref, host: "devbox", start, end, live: false, ...extra });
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
const rank = (g: Group<S>) => Math.max(0, ...g.members.map((m) => (m.needs ? 2 : 0)));
const shown = (m: S) => m.live || (m.end >= 10 && m.start <= 100);
const rows = (merged: boolean, focus?: string) => timelineRows(orderGroups(groupSessions(fleet), rank, focus), merged, shown).map((r) => r.key);

test("rows: separate mode lists each Team's members together, lead first, in the merged order", () => {
	assert.deepEqual(rows(true), ["team:devbox/beta@1", "solo-1", "team:other/alpha@11", "team:devbox/alpha@15", "solo-2"]);
	assert.deepEqual(rows(false), ["b-w1", "b-w2", "solo-1", "other-a", "a-lead", "a-w1", "a-w2", "solo-2"]);
	const groupsOf = (merged: boolean) => [...new Set(timelineRows(orderGroups(groupSessions(fleet), rank), merged, shown).map((r) => r.group.key))];
	assert.deepEqual(groupsOf(false), groupsOf(true));
	assert.deepEqual(rows(false, "a-w2").slice(0, 3), ["a-lead", "a-w1", "a-w2"]);
});

test("rows: the reader's place survives a toggle; a reused Team name stays two groups", () => {
	const ROW = 56;
	const groups = orderGroups(groupSessions(fleet), rank);
	const separate = timelineRows(groups, false, shown), merged = timelineRows(groups, true, shown);
	const anchor = anchorAt(separate, separate.findIndex((r) => r.key === "a-w1") * ROW + 10, ROW)!;
	assert.deepEqual(anchor, { group: "team:devbox/alpha@15", row: 1, px: 10 });
	assert.equal(scrollFor(merged, anchor, ROW), merged.findIndex((r) => r.key === "team:devbox/alpha@15") * ROW + 10);
	const reused = [
		s("x-lead-1", 10, 30, { team: "x", role: "lead" }), s("x-w-early", 8, 20, { team: "x", role: "worker" }),
		s("x-w-1", 12, 28, { team: "x", role: "worker" }), s("x-lead-2", 40, 60, { team: "x", role: "lead" }),
		s("x-w-2", 42, 55, { team: "x", role: "worker" }),
	];
	assert.deepEqual(groupSessions(reused).map((g) => [g.key, g.members.map((m) => m.ref)]), [
		["team:devbox/x@10", ["x-lead-1", "x-w-early", "x-w-1"]], ["team:devbox/x@40", ["x-lead-2", "x-w-2"]]]);
});

test("totals: drawn-area totals equal fixture sums on bucket edges and count edge buckets in proportion", () => {
	const B = 900_000;
	const at = (i: number) => 1_000 * B + i * B;
	const lead = { start: at(0) + 300_000, end: at(3) + 600_000, buckets: [[at(0), 1000, 0.1], [at(1), 2000, 0.2], [at(3), 4000, 0.4]] as Bucket[] };
	const worker = { start: at(1), end: at(2) + 60_000, buckets: [[at(1), 300, 0.03], [at(2), 500, 0.05]] as Bucket[] };
	const merged = { start: lead.start, end: lead.end, buckets: mergeBuckets([lead, worker]) };
	const sum = (b: Bucket[], unit: Unit, from = -Infinity, to = Infinity) => b.filter((x) => x[0] >= from && x[0] < to).reduce((n, x) => n + x[unit], 0);
	assert.equal(laneTotal(merged.buckets, merged, [at(-4), at(8)], B, 1), 7800);
	assert.equal(laneTotal(merged.buckets, merged, [at(1), at(3)], B, 1), 2800);
	for (const unit of [1, 2] as const) assert.ok(Math.abs(laneTotal(lead.buckets, lead, [at(1), at(3)], B, unit) - sum(lead.buckets, unit, at(1), at(3))) < 1e-9);
	assert.equal(laneTotal(lead.buckets, lead, [at(0) + 600_000, at(1)], B, 1), 500);
	assert.equal(laneTotal(lead.buckets, lead, [at(3), at(3) + 300_000], B, 1), 2000);
});

test("brush: pans, clamps, never crosses below one bucket, selects either direction", () => {
	const m = MIN_SPAN;
	const bounds: TimeRange = [0, 120 * m], initial: TimeRange = [30 * m, 60 * m];
	assert.equal(MIN_SPAN, 3_600_000);
	assert.deepEqual(brushRange("pan", initial, 40 * m, 50 * m, bounds), [40 * m, 70 * m]);
	assert.deepEqual(brushRange("pan", initial, 40 * m, -100 * m, bounds), [0, 30 * m]);
	assert.deepEqual(brushRange("start", initial, 0, 90 * m, bounds), [59 * m, 60 * m]);
	assert.deepEqual(brushRange("end", initial, 0, -10 * m, bounds), [30 * m, 31 * m]);
	assert.deepEqual(brushRange("select", initial, 40 * m, 20 * m, bounds), [20 * m, 40 * m]);
	assert.deepEqual(brushRange("select", initial, 110 * m, 121 * m, bounds), [109 * m, 120 * m]);
});

test("window: cycles 96/48/24/12, Custom returns to 96, never wider than 96 h", () => {
	let current: TimelineWindow = 96;
	for (const expected of [48, 24, 12, 96]) assert.equal((current = nextTimelineWindow(current)), expected);
	assert.equal(nextTimelineWindow("Custom"), 96);
	const now = 1_000_000_000;
	for (const hours of [96, 48, 24, 12] as const) assert.equal(timelineWindow(...windowRange(hours, now)), hours);
	assert.equal(timelineWindow(now - 12345, now), "Custom");
	assert.deepEqual(windowRange(120, now), windowRange(96, now));
	assert.equal(nearest([[10, 1], [20, 2]], 15), 1);
	assert.equal(nearest([[10, 1], [20, 2]], 16), 2);
});

const H = 3_600_000;
const solo = ids.session("solo"), team = ids.session("team");
const row = (workspace: typeof solo, name: string, attention: "none" | "needs-you" = "none"): RolePlaceRow => ({
	workspace, kind: SessionWorkspace.name, name, role: "editor", path: [{ workspace, name }],
	activity: { madeAt: epochOf(0), touchedAt: epochOf(100 * H), attention },
});
function bucket(session: typeof solo, conversation: string, hour: number, entry: number, tokens: number): MetricBucket {
	return {
		session, conversation: ids.conversation(conversation), hour: epochOf(hour * H), at: epochOf(hour * H + 600_000), entry: ids.entry(entry), message: ids.entry(entry),
		events: 1, inputs: 0, assistants: 1, tools: 0, errors: 0, input: tokens, output: 0, cacheRead: 0, cacheWrite: 0,
		cost: tokens / 1000, usageCount: 1, costCount: 1,
	};
}

test("adapter: a session with Workers is one Team led by its main conversation; others are solo", () => {
	const sessions = fleetSessions([row(solo, "Solo"), row(team, "Team", "needs-you")], {
		buckets: [bucket(solo, "1", 90, 3, 10), bucket(team, "2", 91, 9, 5), bucket(team, "1", 92, 12, 7), bucket(team, "1", 90, 4, 1),
			bucket(ids.session("hidden"), "1", 90, 1, 999)],
	});
	assert.deepEqual(sessions.map((x) => [x.ref, x.team, x.role]), [[`${solo}/1`, undefined, undefined], [`${team}/2`, team, "worker"], [`${team}/1`, team, "lead"]]);
	const lead = sessions.find((x) => x.role === "lead")!;
	assert.deepEqual(lead.buckets, [[90 * H, 1, 0.001], [92 * H, 7, 0.007]]);
	assert.deepEqual(lead.entries, [[90 * H + 600_000, 4], [92 * H + 600_000, 12]]);
	assert.equal(lead.start, 90 * H);
	const groups = orderGroups(groupSessions(sessions), (g) => attentionRank(g.members));
	const merged = timelineRows(groups, true, () => true);
	assert.deepEqual(merged.map((r) => [r.key, r.target.conversation]), [[`team:roam/${team}@${90 * H}`, "1"], [`${solo}/1`, "1"]]);
	const led = fleetSessions([row(team, "Team")], { buckets: [bucket(team, "2", 91, 9, 5), bucket(team, "1", 92, 12, 7)] }, new Map([[team, ids.conversation("2")]]));
	assert.equal(led.find((x) => x.role === "lead")!.conversation, "2");
	assert.equal(attentionRank(fleetSessions([row(solo, "Solo")], { buckets: [bucket(solo, "1", 90, 3, 10)] }), new Set([solo])), 1);
});

test("address: defaults format to nothing; segments round-trip; malformed ones are rejected", () => {
	assert.deepEqual(formatTimeline({ unit: 1, merged: true }), []);
	const state = { unit: 2 as const, merged: false, range: [1_000, 3_601_000] as TimeRange };
	assert.deepEqual(formatTimeline(state), ["dollars", "separate", "from", "1000", "to", "3601000"]);
	assert.deepEqual(parseTimeline(formatTimeline(state)), state);
	assert.deepEqual(parseTimeline(["separate"]), { unit: 1, merged: false });
	for (const bad of [["separate", "dollars"], ["from", "5", "to", "4"], ["from", "x", "to", "9"], ["from", "1"], ["tokens"], [""]])
		assert.equal(parseTimeline(bad), undefined, JSON.stringify(bad));
});

test("axis: a phone's short tick names the coarsest unit that still tells the ticks apart", () => {
	const at = (day: number, hour: number) => new Date(2026, 10, day, hour, 5).getTime();
	assert.equal(shortTick(at(5, 9), at(5, 1), at(5, 23), "en-US"), "9:05 AM");
	assert.equal(shortTick(at(5, 9), at(2, 9), at(6, 9), "en-US"), "Thu 9:05 AM");
	assert.equal(shortTick(at(5, 9), at(1, 9), at(20, 9), "en-US"), "Nov 5");
});
