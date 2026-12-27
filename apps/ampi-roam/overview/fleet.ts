/**
 * The fleet Timeline's pure model: rows, totals, range brush and window math, ported from the original AmPi Timeline
 * (apps/ampi/web/src/views/cos/{rows,totals,range,window}.ts), plus the adapter from Roam's hourly metrics index.
 *
 *   Sessions ─▶ groups (a Team on its Host, else one Session) ─▶ group order ─▶ per group: one Team row, or its members
 *
 * - Group: one Team lifetime on its Host, else one Session. A Team name can be reused, so each lead Session starts a
 *   lifetime, and a member joins the latest lead that started at or before it, else the earliest lead. Without a lead
 *   the name is one lifetime. Key: `team:<host>/<name>@<lifetime start>`.
 * - Group order: the focused group first, then attention (needs you, then a new answer), then the earliest start, then key.
 * - Member order: the lead first, then start, then ref.
 * - Merging Team members changes only the rendering inside each Team group, so the rows of other groups keep their order.
 *
 * Roam mapping (fleetSessions): a row model "Session" is one indexed conversation; a Team is one Roam session with more
 * than one indexed conversation (its main conversation leads, the others are its Workers).
 */
import { type RolePlaceRow, type SessionId, sessionOf } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import type { MetricBucket, TimelineResult } from "../metrics/contract.ts";

// ── rows ────────────────────────────────────────────────────────────────────────────────────────────────────────────
export type RowSession = { ref: string; host: string; team?: string; role?: string; start: number; end: number };
export type Group<S extends RowSession> = { key: string; team: boolean; members: S[]; start: number; end: number };
/** One rendered row: a whole group, or one member of an expanded Team group. */
export type Row<S extends RowSession> = {
	key: string;
	group: Group<S>;
	members: S[];
	target: S;
	team: boolean;
	position?: "first" | "middle" | "last" | "only";
};

const byMember = (a: RowSession, b: RowSession) =>
	Number(b.role === "lead") - Number(a.role === "lead") || a.start - b.start || a.ref.localeCompare(b.ref);

export function groupSessions<S extends RowSession>(sessions: S[]): Group<S>[] {
	const teams = new Map<string, S[]>(),
		groups = new Map<string, S[]>();
	const add = (key: string, s: S) => {
		const members = groups.get(key) ?? [];
		members.push(s);
		groups.set(key, members);
	};
	for (const s of sessions)
		if (s.team) {
			const name = `team:${s.host}/${s.team}`;
			teams.set(name, [...(teams.get(name) ?? []), s]);
		} else add(s.ref, s);
	for (const [name, members] of teams) {
		const leads = members
			.filter((s) => s.role === "lead")
			.map((s) => s.start)
			.sort((a, b) => a - b);
		const first = leads[0] ?? Math.min(...members.map((s) => s.start));
		for (const s of members) add(`${name}@${leads.findLast((t) => t <= s.start) ?? first}`, s);
	}
	return [...groups].map(([key, members]) => ({
		key,
		team: key.startsWith("team:"),
		members: members.sort(byMember),
		start: Math.min(...members.map((s) => s.start)),
		end: Math.max(...members.map((s) => s.end)),
	}));
}

/** Sorts groups in place by the documented group order. `rank` reads attention over all members of a group. */
export function orderGroups<S extends RowSession>(
	groups: Group<S>[],
	rank: (g: Group<S>) => number,
	focus?: string | null,
): Group<S>[] {
	const focused = (g: Group<S>) => Number(Boolean(focus) && g.members.some((s) => s.ref === focus));
	const ranks = new Map(groups.map((g) => [g.key, rank(g)]));
	return groups.sort(
		(a, b) =>
			focused(b) - focused(a) ||
			ranks.get(b.key)! - ranks.get(a.key)! ||
			a.start - b.start ||
			a.key.localeCompare(b.key),
	);
}

/**
 * Rows for ordered groups. `shown` filters Sessions (range, liveness); a group shows when any member shows. A merged
 * Team row carries every member, so its spend stays the Team's; an expanded group lists only its shown members.
 */
export function timelineRows<S extends RowSession>(
	groups: Group<S>[],
	merged: boolean,
	shown: (s: S) => boolean,
): Row<S>[] {
	return groups.flatMap((group): Row<S>[] => {
		const visible = group.members.filter(shown);
		if (!visible.length) return [];
		if (!group.team || merged)
			return [{ key: group.key, group, members: group.members, target: group.members[0]!, team: group.team }];
		return visible.map((s, i) => ({
			key: s.ref,
			group,
			members: [s],
			target: s,
			team: false,
			position:
				visible.length === 1 ? "only" : i === 0 ? "first" : i === visible.length - 1 ? "last" : "middle",
		}));
	});
}

/** The reader's place: the group at the top of the viewport, the row inside it, and the pixels into that row. */
export type Anchor = { group: string; row: number; px: number };

export function anchorAt(rows: Row<RowSession>[], scrollTop: number, rowHeight: number): Anchor | undefined {
	const index = Math.min(rows.length - 1, Math.max(0, Math.floor(scrollTop / rowHeight)));
	const row = rows[index];
	if (!row) return undefined;
	const first = rows.findIndex((r) => r.group.key === row.group.key);
	return { group: row.group.key, row: index - first, px: scrollTop - index * rowHeight };
}

/** The scroll offset that puts the anchored group back at the same place; undefined when the group left the rows. */
export function scrollFor(rows: Row<RowSession>[], anchor: Anchor, rowHeight: number): number | undefined {
	const first = rows.findIndex((r) => r.group.key === anchor.group);
	if (first < 0) return undefined;
	let last = first;
	while (rows[last + 1]?.group.key === anchor.group) last++;
	return Math.min(last, first + anchor.row) * rowHeight + anchor.px;
}

// ── totals ──────────────────────────────────────────────────────────────────────────────────────────────────────────
/** `[start, tokens, dollars]`; index 1 or 2 selects the unit. */
export type Bucket = [number, number, number];
export type Unit = 1 | 2;
type Life = { start: number; end: number };

/** A merged Team lane draws and totals the sum of its members' buckets. */
export function mergeBuckets(members: { buckets: Bucket[] }[]): Bucket[] {
	const sums = new Map<number, Bucket>();
	for (const member of members)
		for (const b of member.buckets) {
			const sum = sums.get(b[0]) ?? [b[0], 0, 0];
			sum[1] += b[1];
			sum[2] += b[2];
			sums.set(b[0], sum);
		}
	return [...sums.values()].sort((a, b) => a[0] - b[0]);
}

/** The time a lane draws for one bucket: the bucket clipped to the lane's life, at least one second. */
export function drawnSpan(b: Bucket, life: Life, bucketMs: number): [number, number] {
	return [Math.max(life.start, b[0]), Math.min(Math.max(life.end, life.start + 1000), b[0] + bucketMs)];
}

/**
 * A lane's total over a range equals its drawn area: each bucket counts in proportion to the part of its drawn span
 * inside the range. Ranges on bucket edges, or covering the lane's life, give exact bucket sums.
 */
export function laneTotal(
	buckets: Bucket[],
	life: Life,
	range: [number, number],
	bucketMs: number,
	unit: Unit,
): number {
	let total = 0;
	for (const b of buckets) {
		const [start, end] = drawnSpan(b, life, bucketMs);
		const inside = Math.min(end, range[1]) - Math.max(start, range[0]);
		if (end > start && inside > 0) total += (b[unit] * inside) / (end - start);
	}
	return total;
}

// ── range brush ─────────────────────────────────────────────────────────────────────────────────────────────────────
export type TimeRange = [number, number];
export type BrushMode = "pan" | "start" | "end" | "select";
/** Roam's index is hourly, so the narrowest range is one bucket (the original: one minute over 15-minute buckets). */
export const MIN_SPAN = 3_600_000;
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

/** Pointer times use the full overview domain, independent of the current viewport. */
export function brushRange(
	mode: BrushMode,
	initial: TimeRange,
	anchor: number,
	point: number,
	bounds: TimeRange,
): TimeRange {
	const [min, max] = bounds;
	const [from, to] = initial;
	if (mode === "start") return [Math.round(clamp(point, min, to - MIN_SPAN)), to];
	if (mode === "end") return [from, Math.round(clamp(point, from + MIN_SPAN, max))];
	const span = Math.min(max - min, Math.max(MIN_SPAN, mode === "pan" ? to - from : Math.abs(point - anchor)));
	const start = clamp(
		mode === "pan" ? from + point - anchor : point < anchor ? anchor - span : anchor,
		min,
		max - span,
	);
	return [Math.round(start), Math.round(start + span)];
}

// ── window ──────────────────────────────────────────────────────────────────────────────────────────────────────────
export type TimelineWindow = 96 | 48 | 24 | 12 | "Custom" | "Session life";
const HOUR = 3_600_000;

export function timelineWindow(from?: number, to?: number, sessionLife = false): TimelineWindow {
	if (from === undefined || to === undefined) return sessionLife ? "Session life" : 96;
	return ([96, 48, 24, 12] as const).find((hours) => Math.abs(to - from - hours * HOUR) < 1) ?? "Custom";
}

export function nextTimelineWindow(current: TimelineWindow, panel = false): Exclude<TimelineWindow, "Custom"> {
	if (current === "Custom" || current === "Session life") return 96;
	return current === 96 ? 48 : current === 48 ? 24 : current === 24 ? 12 : panel ? "Session life" : 96;
}

export function windowRange(hours: number, now: number): [number, number] {
	return [now - Math.min(96, hours) * HOUR, now];
}

// ── axis ────────────────────────────────────────────────────────────────────────────────────────────────────────────
const DAY = 86_400_000;
/**
 * A phone's short axis label (the original's cos/axis.ts). Each label stays exact: the range picks the coarsest unit
 * that still tells its ticks apart, and a label never drops characters to fit.
 */
export function shortTick(t: number, from: number, to: number, locales: Intl.LocalesArgument = []): string {
	const at = new Date(t);
	const time = at.toLocaleTimeString(locales, { hour: "numeric", minute: "2-digit" });
	if (new Date(from).toDateString() === new Date(to).toDateString()) return time;
	// Under six days, a weekday names one day; at six or more, the first and last ticks could share a weekday.
	if (to - from < 6 * DAY) return `${at.toLocaleDateString(locales, { weekday: "short" })} ${time}`;
	if (to - from < 300 * DAY) return at.toLocaleDateString(locales, { month: "short", day: "numeric" });
	return at.toLocaleDateString(locales, { month: "short", year: "numeric" });
}

// ── nearest entry ───────────────────────────────────────────────────────────────────────────────────────────────────
/** The entry nearest `t` in `entries` sorted by time; ties go to the earlier one. */
export function nearest<E>(entries: [number, E][], t: number): E | undefined {
	let lo = 0,
		hi = entries.length;
	while (lo < hi) {
		const mid = (lo + hi) >>> 1;
		if (entries[mid]![0] < t) lo = mid + 1;
		else hi = mid;
	}
	const a = entries[lo - 1],
		b = entries[lo];
	return !a ? b?.[1] : !b || t - a[0] <= b[0] - t ? a[1] : b[1];
}

// ── Roam adapter ────────────────────────────────────────────────────────────────────────────────────────────────────
/** The metrics index aggregates per UTC hour and prunes events older than 96 hours (metrics/database.ts). */
export const BUCKET_MS = HOUR;
export const SCOPE_MS = 96 * HOUR;
/** Roam's root conversation (sessions' ROOT_MAIN): the leader unless the caller knows the session's main. */
const ROOT = "1" as ConversationKey;
const HOST = "roam";

type DirectoryRow = Pick<RolePlaceRow, "workspace" | "name" | "activity">;
type Attention = NonNullable<RolePlaceRow["activity"]>["attention"];

/** One indexed conversation as a Timeline row session. */
export type FleetSession = RowSession & {
	session: SessionId;
	conversation: ConversationKey;
	/** The Roam session's name. */
	title: string;
	buckets: Bucket[];
	/** `[newest event time, newest message]` per hourly bucket that has a message, by time. */
	entries: [number, MetricBucket["entry"]][];
	/** Usage and cost record counts: a lane with usage but no cost record has no reported price. */
	usage: number;
	costs: number;
	live: boolean;
	attention: Attention;
};

/**
 * Row sessions for the visible directory rows from one index result. `start` is the first indexed hour (the index
 * keeps no first-event time); `end` is the newest indexed event. Buckets of sessions outside `rows` are dropped.
 */
export function fleetSessions(
	rows: readonly DirectoryRow[],
	result: Pick<TimelineResult, "buckets">,
	leads?: ReadonlyMap<SessionId, ConversationKey>,
): FleetSession[] {
	const byId = new Map(rows.map((row) => [sessionOf(row.workspace), row]));
	const found = new Map<SessionId, Map<ConversationKey, MetricBucket[]>>();
	for (const b of result.buckets) {
		if (!byId.has(b.session)) continue;
		const conversations = found.get(b.session) ?? new Map<ConversationKey, MetricBucket[]>();
		found.set(b.session, conversations);
		conversations.set(b.conversation, [...(conversations.get(b.conversation) ?? []), b]);
	}
	const sessions: FleetSession[] = [];
	for (const [session, conversations] of found) {
		const row = byId.get(session)!;
		const lead = leads?.get(session) ?? ROOT;
		const attention = row.activity?.attention ?? "none";
		for (const [conversation, list] of conversations) {
			list.sort((a, b) => a.hour - b.hour);
			sessions.push({
				ref: `${session}/${conversation}`,
				host: HOST,
				session,
				conversation,
				title: row.name || "Untitled session",
				...(conversations.size > 1 ? { team: session, role: conversation === lead ? "lead" : "worker" } : {}),
				start: list[0]!.hour,
				end: Math.max(...list.map((b) => b.at)),
				buckets: list.map((b) => [b.hour, b.input + b.output + b.cacheRead + b.cacheWrite, b.cost]),
				// Only messages Coding can show: a bucket's newest event may be a tool step. Hours without one are skipped.
				entries: list
					.flatMap((b): [number, MetricBucket["entry"]][] => (b.message === undefined ? [] : [[b.at, b.message]]))
					.sort((a, b) => a[0] - b[0]),
				usage: list.reduce((n, b) => n + b.usageCount, 0),
				costs: list.reduce((n, b) => n + b.costCount, 0),
				live: attention === "working",
				attention,
			});
		}
	}
	return sessions;
}

/** Group attention: a failed run or a flag first, then a new answer the owner has not read (native ReadAt). */
export function attentionRank(members: readonly FleetSession[], unread?: ReadonlySet<string>): 0 | 1 | 2 {
	if (members.some((s) => s.attention === "failed" || s.attention === "needs-you")) return 2;
	return members.some((s) => unread?.has(s.session)) ? 1 : 0;
}

/** Sessions in the fleet scope: touched within 96 hours of `now`, or with current activity. */
export function inScope(row: DirectoryRow, now: number): boolean {
	const activity = row.activity;
	// No activity fact for this row: unknown, so the index decides.
	if (!activity) return true;
	return activity.attention !== "none" || (activity.touchedAt || activity.madeAt || 0) >= now - SCOPE_MS;
}

// ── address ─────────────────────────────────────────────────────────────────────────────────────────────────────────
/** What survives Back from Coding: the original kept these in its URL (`unit`, `teams`, `from`, `to`). */
export type TimelineState = { unit: Unit; merged: boolean; range?: TimeRange };
export const DEFAULT_STATE: TimelineState = { unit: 1, merged: true };

/**
 * The segments after `~timeline`, defaults left out, in this order: `dollars`, `separate`, `from/<ms>/to/<ms>`.
 * Example: `["dollars", "separate", "from", "1700000000000", "to", "1700086400000"]`; `[]` is tokens, merged, 96 h.
 */
export function formatTimeline(state: TimelineState): string[] {
	return [
		...(state.unit === 2 ? ["dollars"] : []),
		...(state.merged ? [] : ["separate"]),
		...(state.range ? ["from", String(state.range[0]), "to", String(state.range[1])] : []),
	];
}

const MS = /^(0|[1-9][0-9]{0,15})$/;
/** The state in `segments`; `undefined` when malformed (a route rejects it rather than guess). */
export function parseTimeline(segments: readonly string[]): TimelineState | undefined {
	let i = 0;
	const state: TimelineState = { ...DEFAULT_STATE };
	if (segments[i] === "dollars") (state.unit = 2), i++;
	if (segments[i] === "separate") (state.merged = false), i++;
	if (segments[i] === "from") {
		const [, from, word, to] = segments.slice(i, i + 4);
		if (word !== "to" || !from || !to || !MS.test(from) || !MS.test(to) || Number(to) <= Number(from)) return undefined;
		state.range = [Number(from), Number(to)];
		i += 4;
	}
	return i === segments.length ? state : undefined;
}
