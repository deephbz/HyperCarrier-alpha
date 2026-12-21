/**
 * The fleet Timeline page: the original AmPi Timeline (apps/ampi/web/src/views/cos/Timeline.tsx, docs/one-gui-views.md
 * §3.3) on Roam's hourly metrics index. One lane per Team (a session's leader conversation and its Workers) or solo
 * session; band width = spend per hourly bucket; one index read per page of sessions, then every control is local.
 *
 * Deliberate deviations from the original, each forced by a Roam fact:
 * - Buckets are hourly and pruned at 96 h, so the narrowest range is one hour and a click opens the newest message of
 *   the indexed hour nearest the pointer (the index keeps one message per hour), resolved without a round trip.
 * - The index is read on demand (a snapshot with Refresh), at most 64 sessions per read, paged explicitly.
 * - Attention is the directory's flag or failed run, and the caller's native unread set; never a decision.
 * - Range and switches live in the caller's address (value/onChange); there is no focus or moment parameter.
 *   A committed range is absolute, as the original's from/to: it is clamped to the newest read's 96 hours.
 * - The entry link carries no side pane: Coding's address is a side part or a message, never both.
 * - Lanes scroll inside the page at every width, so the range brush stays visible at the bottom; the original phone
 *   layout made the page the scroller with a sticky axis instead. Phone axis labels and their grid are the original's.
 * - A lane's second line adds the Team size last (`Team (2)`) after total, working and attention.
 */
import { type RolePlaceRow, type SessionId, sessionOf } from "@earendil-works/p4/v1";
import { CodingApp } from "@earendil-works/p4/v1/coding";
import type { ConversationKey } from "@earendil-works/p4/v1/harness";
import { SessionWorkspace } from "@earendil-works/p4/v1/sessions";
import { type Links, PageConnection, useAction, useHeld, useLinks, usePreHold, useRegistry } from "@earendil-works/p4/v1/web";
import { Fragment, memo, type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { prepareCoding } from "../board/ahead.ts";
import { Metrics, type TimelineResult } from "../metrics/contract.ts";
import {
	type Anchor,
	anchorAt,
	attentionRank,
	BUCKET_MS,
	type BrushMode,
	brushRange,
	type Bucket,
	drawnSpan,
	type FleetSession,
	fleetSessions,
	groupSessions,
	inScope,
	laneTotal,
	mergeBuckets,
	MIN_SPAN,
	nearest,
	nextTimelineWindow,
	orderGroups,
	type Row,
	SCOPE_MS,
	scrollFor,
	shortTick,
	timelineRows,
	timelineWindow,
	DEFAULT_STATE,
	formatTimeline,
	parseTimeline,
	type TimelineState,
	type TimeRange,
	type Unit,
	windowRange,
} from "./fleet.ts";
import { useJump } from "../side/jump.ts";
import css from "./fleet.module.css";
import { useRootFontSize } from "./text-size.ts";

export type FleetTimelineProps = {
	/** Keep the page read warm beside Overview, but mount controls and lanes only while visible. */
	active?: boolean;
	/** The directory rows the board holds; only session rows in the 96-hour scope are read. */
	rows: readonly RolePlaceRow[];
	/** Sessions with an answer newer than the person's native read mark (ReadAt below answeredAt). */
	unread?: ReadonlySet<string>;
	/** Each session's main conversation, where known; else the root conversation leads. */
	leads?: ReadonlyMap<SessionId, ConversationKey>;
	/** The address segments after `~timeline` (fleet.ts formatTimeline); without it the state stays local. */
	value?: readonly string[];
	/** A committed change: unit, Team mode and window push (`replace: false`); a brush commit replaces. */
	onChange?: (segments: string[], options: { replace: boolean }) => void;
};

type Band = Row<FleetSession> & { title: string; buckets: Bucket[]; start: number; end: number };
/** A lane's height in rem (`.row svg` in fleet.module.css): 56px at Pi Roam's 100 % text size. */
export const LANE_REM = 3.5;
const X = 1000;
const PAGE = 64;
const HINT = "Hover a stream to inspect its bucket. Click to open the nearest message.";
const stamp = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
const dateTime = (t: number) => stamp.format(t);
const compact = new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 });
const money = (n: number) => (n > 0 && n < 0.01 ? "<$0.01" : `$${n.toFixed(2)}`);
const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;

/** A lane's amount in the current unit. Dollars never turn a missing price into zero. */
function amount(unit: Unit, total: number, members: readonly FleetSession[]) {
	if (unit === 1) return compact.format(Math.round(total));
	const usage = members.reduce((n, s) => n + s.usage, 0),
		costs = members.reduce((n, s) => n + s.costs, 0);
	if (!costs) return "no price reported";
	return costs < usage ? `${money(total)} + ?` : money(total);
}

function memberLabel(s: FleetSession) {
	return s.role === "lead" ? "Leader" : s.role === "worker" ? `Worker · conversation ${s.conversation}` : undefined;
}

function conversationHref(links: Links, s: FleetSession, entry?: number) {
	return links.href(
		{ kind: "workspace", workspace: s.session },
		{
			kind: "app",
			app: CodingApp,
			piece: ["~c", s.conversation, ...(entry === undefined ? [] : ["~entry", String(entry)])],
		},
	);
}

/**
 * The lanes' scroll offset under the top of whichever element scrolls them (the original's rows.ts laneOffset): the
 * lane list on a tall page, the Timeline section when it is the one scroller.
 */
function laneOffset(node: HTMLElement, lanes: HTMLElement): number {
	const page = node.closest("section") ?? node;
	const box = lanes.getBoundingClientRect();
	const top = Math.max(node.getBoundingClientRect().top, page.getBoundingClientRect().top);
	// Display zoom scales the client rects; the row height is in CSS px.
	return Math.max(0, (top - box.top) * (box.height ? lanes.offsetHeight / box.height : 1));
}
/** The element that scrolls the lanes now: the lane list when it overflows, else the Timeline section. */
const laneScroller = (node: HTMLElement): HTMLElement =>
	node.scrollHeight > node.clientHeight ? node : (node.closest("section") ?? node);

export function FleetTimeline({ active = true, rows, unread, leads, value, onChange }: FleetTimelineProps) {
	// The scope is cut once per mount and Refresh, so a session does not leave the page while it is read.
	const [attempt, retry] = useState(0);
	const all = useMemo(() => {
		const now = Date.now();
		return rows
			.filter((row) => row.kind === SessionWorkspace.name && inScope(row, now))
			.sort((a, b) => a.workspace.localeCompare(b.workspace));
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [rows, attempt]);
	const [offset, move] = useState(0);
	const start = offset < all.length ? offset : 0;
	const current = useMemo(() => all.slice(start, start + PAGE), [all, start]);
	// A change of activity on the same sessions is not a reason to read the index again.
	const key = JSON.stringify(current.map((row) => [row.workspace, row.role]));
	const connection = useRegistry(PageConnection);
	const connected = connection === undefined || connection === "connected";
	const paging = all.length > PAGE && (
		<nav className={css.paging} aria-label="Timeline sessions" data-timeline-page="">
			<button type="button" disabled={!start} onClick={() => move(start - PAGE)}>
				Previous
			</button>
			<span>
				Sessions {start + 1}–{start + current.length} of {all.length}
			</span>
			<button type="button" disabled={start + PAGE >= all.length} onClick={() => move(start + PAGE)}>
				Next
			</button>
		</nav>
	);
	const refresh = (
		<button type="button" disabled={!connected} onClick={() => retry((n) => n + 1)}>
			Refresh
		</button>
	);
	if (!connected || !current.length) return active ? (
		<section aria-label="Fleet timeline" className={css.fleet} data-ampi-fleet-timeline="">
			<Empty refresh={refresh}>{!connected ? "Reconnect to read indexed usage." : "No Sessions were active in the last 96 hours."}</Empty>
		</section>
	) : null;
	return <Read key={`${key}:${attempt}`} pageKey={key} active={active} rows={current} unread={unread} leads={leads}
		value={value} onChange={onChange} paging={paging} refresh={refresh} />;
}

function Empty({ children, refresh, alert }: { children: ReactNode; refresh: ReactNode; alert?: boolean }) {
	return (
		<>
			<header className={css.header}>
				<h1>Timeline</h1>
				<span className={css.spacer} />
				{refresh}
			</header>
			<p className={css.empty} role={alert ? "alert" : "status"}>
				{children}
			</p>
		</>
	);
}

type ReadProps = Omit<FleetTimelineProps, "rows"> & { pageKey: string; rows: readonly RolePlaceRow[]; paging: ReactNode; refresh: ReactNode };

// One page of counts per native Metrics reference. Its plain access object lasts through Roam's 30 s linger
// (including Back), not across page hosts or release. Never use it without a live grant and matching sessions/roles.
const previous = new WeakMap<object, { pageKey: string; result: TimelineResult }>();

/** One index read for this page of sessions; Refresh and a page change each mount their own Read. */
function Read(props: ReadProps) {
	const hold = useHeld(Metrics, {}, []);
	const held = hold.kind === "ready" ? hold.held : undefined;
	const { overlap } = useAction(held);
	const [sessions] = useState<SessionId[]>(() => props.rows.map((row) => sessionOf(row.workspace)));
	type Answer = { grant: object; result?: TimelineResult };
	const [answer, setAnswer] = useState<Answer>();
	const request = useRef<{ grant: object; reply: Promise<Answer> } | undefined>(undefined);
	useEffect(() => {
		if (!held) {
			request.current = undefined;
			return;
		}
		if (request.current?.grant !== held) {
			const reply = overlap((ctx) => held.plain.timeline({ sessions }, ctx)).then(
				(response): Answer => (response.kind === "done" ? { grant: held, result: response.value } : { grant: held }),
			);
			request.current = { grant: held, reply };
		}
		let active = true;
		void request.current.reply.then((value) => {
			if (!active) return;
			if (value.result) previous.set(held.plain, { pageKey: props.pageKey, result: value.result });
			else previous.delete(held.plain);
			setAnswer(value);
		});
		return () => {
			active = false;
		};
	}, [held, overlap, sessions, props.pageKey]);
	if (!props.active) return null;
	const cached = held && previous.get(held.plain);
	const settled = held && answer?.grant === held;
	const result = settled ? answer?.result : cached?.pageKey === props.pageKey ? cached.result : undefined;
	return (
		<section aria-label="Fleet timeline" className={css.fleet} data-ampi-fleet-timeline="">
			{hold.kind === "failed" || hold.kind === "unavailable" ? <Empty refresh={props.refresh}>Usage index unavailable.</Empty>
				: result ? <Lanes {...props} result={result} />
				: settled ? <Empty refresh={props.refresh} alert>Index read failed. Try Refresh.</Empty>
				: <Empty refresh={props.refresh}>Reading usage index…</Empty>}
		</section>
	);
}

/** The address state when the caller holds it, else local state. A malformed address reads as the defaults. */
function useTimelineState(value: ReadProps["value"], onChange: ReadProps["onChange"]) {
	const [local, setLocal] = useState<TimelineState>(DEFAULT_STATE);
	const state = value ? (parseTimeline(value) ?? DEFAULT_STATE) : local;
	const set = (next: Partial<TimelineState>, replace: boolean) => {
		const merged: TimelineState = { ...state, ...next };
		if (!merged.range) delete merged.range;
		if (value && onChange) onChange(formatTimeline(merged), { replace });
		else setLocal(merged);
	};
	return [state, set] as const;
}

function Lanes({ rows, unread, leads, value, onChange, paging, refresh, result }: ReadProps & { result: TimelineResult }) {
	const links = useLinks();
	// The lane height in px for the scroll anchoring: it follows Pi Roam's text size as the lanes do.
	const laneHeight = LANE_REM * useRootFontSize();
	const [{ unit, merged, range: wanted }, set] = useTimelineState(value, onChange);
	const setUnit = (unit: Unit) => set({ unit }, false);
	const setMerged = (merged: boolean) => set({ merged }, false);
	const setRange = (range: TimeRange | undefined, replace = false) => set({ range }, replace);
	const [preview, setPreview] = useState<TimeRange>();
	const [hover, setHover] = useState(HINT);
	const scrollRef = useRef<HTMLDivElement>(null);
	// The snapshot's end is this page's "now": the lanes never claim liveness past the read.
	const now = result.to;
	const fullFrom = now - SCOPE_MS,
		fullTo = now;
	// The original's clamp of an address range to the page scope, at least one bucket wide.
	const range: TimeRange | undefined = wanted && [
		Math.max(fullFrom, Math.min(wanted[0], fullTo - MIN_SPAN)),
		Math.min(fullTo, Math.max(wanted[1], Math.max(fullFrom, Math.min(wanted[0], fullTo - MIN_SPAN)) + MIN_SPAN)),
	];
	const [from, to] = preview ?? range ?? [fullFrom, fullTo];
	const window = timelineWindow(wanted?.[0], wanted?.[1]);
	const sessions = useMemo(() => fleetSessions(rows, result, leads), [rows, result, leads]);
	// Attention as of this read: rows do not reorder under the pointer while the page is open.
	const [seen] = useState(() => ({ unread }));
	const groups = useMemo(
		() => orderGroups(groupSessions(sessions), (g) => attentionRank(g.members, seen.unread)),
		[sessions, seen],
	);
	const bands = useMemo<Band[]>(
		() =>
			timelineRows(groups, merged, (s) => s.live || (s.end >= from && s.start <= to)).map((row) => ({
				...row,
				title: row.target.title,
				buckets: mergeBuckets(row.members),
				start: Math.min(...row.members.map((s) => s.start)),
				end: Math.max(...row.members.map((s) => s.end)),
			})),
		[groups, merged, from, to],
	);
	// A Team toggle keeps the group at the top of the viewport in place (fleet.ts anchorAt/scrollFor), whichever
	// element scrolls the lanes.
	const lanesRef = useRef<HTMLDivElement>(null);
	const place = useRef<Anchor | undefined>(undefined);
	useLayoutEffect(() => {
		const anchor = place.current,
			node = scrollRef.current,
			lanes = lanesRef.current;
		place.current = undefined;
		const top = anchor ? scrollFor(bands, anchor, laneHeight) : undefined;
		if (top !== undefined && node && lanes) laneScroller(node).scrollTop += top - laneOffset(node, lanes);
	}, [bands]);
	const outside = useMemo(
		() => groups.filter((g) => attentionRank(g.members, seen.unread) && (g.end < from || g.start > to)).length,
		[groups, seen, from, to],
	);
	const overview = useMemo(() => {
		const totals = new Map<number, number>();
		for (const session of sessions)
			for (const bucket of session.buckets)
				if (bucket[0] < fullTo && bucket[0] + BUCKET_MS > fullFrom)
					totals.set(bucket[0], (totals.get(bucket[0]) ?? 0) + bucket[unit]);
		const peak = Math.max(0, ...totals.values());
		const x = (t: number) => ((t - fullFrom) / (fullTo - fullFrom)) * X;
		return [...totals]
			.map(([time, spend]) => {
				const h = peak ? (spend / peak) * 16 : 0;
				const start = Math.max(fullFrom, time),
					end = Math.min(fullTo, time + BUCKET_MS);
				return `M${x(start)},${20 - h}H${x(end)}V${20 + h}H${x(start)}Z`;
			})
			.join("");
	}, [sessions, unit, fullFrom, fullTo]);
	const totals = useMemo(
		() => new Map(bands.map((band) => [band.key, laneTotal(band.buckets, band, [from, to], BUCKET_MS, unit)])),
		[bands, from, to, unit],
	);
	const rangeTotal = [...totals.values()].reduce((sum, n) => sum + n, 0);
	const peak = useMemo(
		() =>
			bands.reduce(
				(max, band) =>
					band.buckets.reduce((max, b) => (b[0] < to && b[0] + BUCKET_MS > from ? Math.max(max, b[unit]) : max), max),
				0,
			),
		[bands, unit, from, to],
	);
	const scale = peak ? 21 / peak : 0;
	const zoom = (factor: number) => {
		const span = Math.min(fullTo - fullFrom, Math.max(MIN_SPAN, (to - from) * factor));
		const start = Math.max(fullFrom, Math.min(fullTo - span, (from + to) / 2 - span / 2));
		setPreview(undefined);
		setRange([Math.round(start), Math.round(start + span)], true);
	};
	useEffect(() => {
		const node = scrollRef.current;
		const wheel = (e: WheelEvent) => {
			if (e.ctrlKey || e.altKey || e.shiftKey) {
				e.preventDefault();
				zoom(e.deltaY > 0 ? 1.3 : 0.77);
			}
		};
		node?.addEventListener("wheel", wheel, { passive: false });
		return () => node?.removeEventListener("wheel", wheel);
	});
	useEffect(() => setHover(HINT), [from, to, merged, unit]);
	const next = nextTimelineWindow(window);
	const cycleWindow = () => {
		setPreview(undefined);
		setRange(next === 96 || typeof next !== "number" ? undefined : windowRange(next, now));
	};
	const windowLabel = typeof window === "number" ? `${window} h` : window;
	const shownSessions = new Set(sessions.map((s) => s.session)).size;
	return (
		<>
			<header className={css.header}>
				<h1>Timeline</h1>
				<span className={css.meta}>
					{count(shownSessions, "Session")} · {count(bands.length, "stream")} ·{" "}
					<strong data-timeline-total="" data-value={unit === 1 ? Math.round(rangeTotal) : rangeTotal}>{amount(unit, rangeTotal, sessions)}</strong> in range · read{" "}
					<time dateTime={new Date(now).toISOString()}>{dateTime(now)}</time>
				</span>
				<span className={css.spacer} />
				{refresh}
			</header>
			<nav className={css.toolbar} aria-label="Timeline controls">
				<span>Width</span>
				<button type="button" aria-current={unit === 2 ? "true" : undefined} onClick={() => setUnit(2)}>
					Dollars
				</button>
				<button type="button" aria-current={unit === 1 ? "true" : undefined} onClick={() => setUnit(1)}>
					Tokens
				</button>
				<span className={css.divider} />
				<button
					type="button"
					className={css.teams}
					aria-pressed={merged}
					title={merged ? "Separate Team members" : "Merge Team members"}
					onClick={() => {
						const node = scrollRef.current,
							lanes = lanesRef.current;
						place.current = anchorAt(bands, node && lanes ? laneOffset(node, lanes) : 0, laneHeight);
						setMerged(!merged);
					}}
				>
					{merged ? "Team members merged" : "Team members separated"}
				</button>
				<span className={css.spacer} />
				<button type="button" aria-label={`Time window: ${windowLabel}`} title={`Show ${next} h`} onClick={cycleWindow}>
					{windowLabel}
				</button>
			</nav>
			{paging}
			{result.truncated && (
				<p className={css.caption} role="status">
					Partial index result · read limit reached. Totals may omit records.
				</p>
			)}
			<p className={css.caption}>
				Time → · thickness = {unit === 2 ? "reported dollars" : "tokens (input + output + cache)"} / hour · lane number
				= its total in range · same scale: {unit === 2 ? money(peak) : compact.format(peak)} max · flagged or run failed
				= current activity Roam reports · new answer = an answer since you last read the Session.
				{paging ? " Totals cover the Sessions on this page." : ""}
			</p>
			<p className={css.caption} data-timeline-grain="">The usage index keeps hourly buckets for 96 hours.</p>
			{sessions.length < rows.length && shownSessions < rows.length && (
				<p className={css.caption}>{count(rows.length - shownSessions, "Session")} without indexed usage in the last 96 hours.</p>
			)}
			{outside > 0 && (
				<p className={css.caption}>
					{count(outside, "stream")} with a flag, failed run or new answer {outside === 1 ? "is" : "are"} outside this
					time range.
				</p>
			)}
			<div className={css.axis}>
				<span>Session / Team</span>
				<div>
					{[0, 1, 2, 3, 4].map((i) => {
						const t = from + ((to - from) * i) / 4;
						const read = i === 4 && Math.abs(to - now) < 120_000;
						return (
							<time key={i} dateTime={new Date(t).toISOString()} title={dateTime(t)}>
								<span className={css.tickFull}>
									{read ? "Read · " : ""}
									{dateTime(t)}
								</span>
								<span className={css.tickShort}>{read ? "Read" : shortTick(t, from, to)}</span>
							</time>
						);
					})}
				</div>
			</div>
			<div className={css.scroll} ref={scrollRef}>
				{!sessions.length && <p className={css.empty}>No indexed usage for these Sessions in the last 96 hours.</p>}
				{sessions.length > 0 && !bands.length && (
					<p className={css.empty}>No Sessions in this range. Adjust the range below.</p>
				)}
				<div ref={lanesRef}>
					{bands.map((band) => (
						<Stream
							key={band.key}
							band={band}
							links={links}
							from={from}
							to={to}
							now={now}
							unit={unit}
							scale={scale}
							color={band.group.key.split("").reduce((n, c) => (n * 31 + c.charCodeAt(0)) >>> 0, 0) % 6}
							rank={attentionRank(band.members, seen.unread)}
							total={totals.get(band.key) ?? 0}
							onHover={setHover}
						/>
					))}
				</div>
			</div>
			<div className={css.inspector} role="status">
				{hover}
			</div>
			<RangeBrush
				bounds={[fullFrom, fullTo]}
				range={[from, to]}
				overview={overview}
				onPreview={setPreview}
				onCommit={(next) => {
					setPreview(undefined);
					setRange(next, true);
				}}
			/>
		</>
	);
}

const Stream = memo(function Stream({
	band,
	links,
	from,
	to,
	now,
	unit,
	scale,
	color,
	rank,
	total,
	onHover,
}: {
	band: Band;
	links: Links;
	from: number;
	to: number;
	now: number;
	unit: Unit;
	scale: number;
	color: number;
	rank: 0 | 1 | 2;
	total: number;
	onHover: (text: string) => void;
}) {
	const [at, setAt] = useState((from + to) / 2);
	useEffect(() => setAt((from + to) / 2), [from, to]);
	const x = (t: number) => ((t - from) / (to - from)) * X;
	const top: string[] = [];
	for (const b of band.buckets) {
		const span = drawnSpan(b, band, BUCKET_MS),
			start = Math.max(from, span[0]),
			end = Math.min(to, span[1]);
		if (end <= start || !b[unit]) continue;
		const h = b[unit] * scale;
		// Separate subpaths preserve genuinely empty buckets instead of inventing spend across gaps.
		top.push(`M${x(start)},${28 - h}H${x(end)}V${28 + h}H${x(start)}Z`);
	}
	const target = band.target;
	const jump = useJump(target.session);
	const preHold = usePreHold();
	// The title, badge and band all leave the desk. Start Coding's rail reads on the press, beside Locate.
	const prepare = (to: FleetSession) => (e: { button: number }) => {
		if (e.button === 0) prepareCoding(preHold, to.session, to.conversation);
	};
	const timeAt = (e: { clientX: number; currentTarget: Element }) => {
		const box = e.currentTarget.closest("svg")!.getBoundingClientRect();
		return box.width ? from + ((e.clientX - box.left) / box.width) * (to - from) : at;
	};
	const flagged = band.members.find((s) => s.attention === "failed") ?? band.members.find((s) => s.attention === "needs-you");
	const attention = flagged ? (flagged.attention === "failed" ? "Run failed" : "Flagged") : rank === 1 ? "new answer" : undefined;
	const totalText = amount(unit, total, band.members);
	const role = band.team ? `Team (${band.members.length})` : memberLabel(target);
	const parts: { text: string; node?: ReactNode }[] = [
		{
			text: totalText,
			node: (
				<span
					className={css.total}
					data-lane-total=""
					data-value={unit === 1 ? Math.round(total) : total}
					title={`${band.team ? "Team" : "Session"} total in range: ${unit === 2 ? `$${total.toFixed(4)}` : `${Math.round(total).toLocaleString()} tokens`}`}
				>
					{totalText}
				</span>
			),
		},
		...(band.members.some((s) => s.live) ? [{ text: "working", node: <span className={css.live}>working</span> }] : []),
		...(attention
			? [
					{
						text: attention,
						node: (
							<a
								className={rank === 2 ? css.wait : css.fresh}
								href={conversationHref(links, flagged ?? target)}
								onPointerDown={prepare(flagged ?? target)}
								title={rank === 2 ? "Current activity as Roam reports it, not a request or a decision" : "An answer newer than your read mark"}
							>
								{attention}
							</a>
						),
					},
				]
			: []),
		...(role ? [{ text: role }] : []),
	];
	const report = (t: number) => {
		setAt(t);
		const bucket = Math.floor(t / BUCKET_MS) * BUCKET_MS;
		const b = band.buckets.find((b) => b[0] === bucket);
		const spend = unit === 2 ? `${b ? amount(2, b[2], band.members) : "$0.00"} / hour` : `${compact.format(b?.[1] ?? 0)} tokens / hour`;
		onHover(`${band.title} · ${dateTime(t)} · ${spend} · opens ${band.team ? "the leader’s" : "the"} nearest message`);
	};
	return (
		<div
			className={css.row}
			style={{ height: `${LANE_REM}rem` }}
			data-group={band.group.key}
			data-lane={band.key}
			data-waiting={rank === 2 || undefined}
			data-member={band.position}
		>
			<div className={css.label}>
				<a data-lane-title="" href={conversationHref(links, target)} title={band.title} onPointerDown={prepare(target)}>
					<bdi>{band.title}</bdi>
				</a>
				<span title={parts.map((part) => part.text).join(" · ")}>
					{parts.map((part, i) => (
						<Fragment key={i}>
							{i ? " · " : ""}
							{part.node ?? part.text}
						</Fragment>
					))}
				</span>
			</div>
			<svg viewBox={`0 0 ${X} 56`} preserveAspectRatio="none" role="img" aria-label={`${band.title}, spend over time`}>
				{band.end >= from && band.start <= to && (
					<line x1={Math.max(0, x(band.start))} x2={Math.min(X, x(band.end))} y1="28" y2="28" className={css.duration} />
				)}
				{now >= from && now <= to && <line x1={x(now)} x2={x(now)} y1="0" y2="56" className={css.now} />}
				<a
					href={conversationHref(links, target, nearest(target.entries, at))}
					data-p4-reactivate=""
					onPointerDown={prepare(target)}
					aria-label={`Open ${band.title} at nearest entry`}
					onFocus={() => report(at)}
					onMouseMove={(e) => report(timeAt(e))}
					onClick={(e) => {
						if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
						// The entry nearest the pointer at the click, not at the last hover; keyboard: the focused time.
						const entry = nearest(target.entries, e.detail ? timeAt(e) : at);
						if (entry === undefined) return;
						e.preventDefault();
						jump.open({ conversation: target.conversation, entry });
					}}
				>
					<path className={css.band} data-color={color} d={top.join("")} />
					<rect
						x={Math.max(0, x(band.start))}
						y="4"
						width={Math.max(0, Math.min(X, x(Math.max(band.end, band.start + 60_000))) - Math.max(0, x(band.start)))}
						height="48"
						fill="transparent"
					/>
				</a>
			</svg>
		</div>
	);
});

type Drag = { id: number; mode: BrushMode; x: number; anchor: number; initial: TimeRange; last: TimeRange };
function RangeBrush({
	bounds,
	range,
	overview,
	onPreview,
	onCommit,
}: {
	bounds: TimeRange;
	range: TimeRange;
	overview: string;
	onPreview: (range: TimeRange | undefined) => void;
	onCommit: (range: TimeRange) => void;
}) {
	const drag = useRef<Drag | undefined>(undefined);
	const track = useRef<HTMLDivElement>(null);
	const [min, max] = bounds;
	const [from, to] = range;
	const percent = (time: number) => Math.max(0, Math.min(100, ((time - min) / (max - min)) * 100));
	const point = (x: number) => {
		const box = track.current!.getBoundingClientRect();
		return min + Math.max(0, Math.min(1, box.width ? (x - box.left) / box.width : 0)) * (max - min);
	};
	const modeOf = (target: EventTarget) => (target as HTMLElement).closest<HTMLElement>("[data-brush-mode]");
	return (
		<div className={css.range}>
			<div
				className={css.brush}
				ref={track}
				role="group"
				aria-label="Timeline range brush"
				onPointerDown={(e) => {
					if (e.button !== 0 || drag.current) return;
					e.preventDefault();
					const mode = modeOf(e.target)?.dataset.brushMode as BrushMode | undefined;
					const anchor = point(e.clientX);
					const initial: TimeRange = [from, to];
					const span = Math.min(to - from, max - min);
					// A click on empty space centers the current window; a drag selects from its anchor.
					const last = mode ? initial : brushRange("pan", initial, from, anchor - span / 2, bounds);
					drag.current = { id: e.pointerId, mode: mode ?? "select", x: e.clientX, anchor, initial, last };
					track.current!.setPointerCapture?.(e.pointerId);
					if (mode === "start" || mode === "end") modeOf(e.target)?.focus();
					onPreview(last);
				}}
				onPointerMove={(e) => {
					const current = drag.current;
					if (!current || current.id !== e.pointerId || (current.mode === "select" && Math.abs(e.clientX - current.x) < 3))
						return;
					const time = point(e.clientX);
					// Preserve the grab offset inside a handle's hit area.
					const target =
						current.mode === "start"
							? current.initial[0] + time - current.anchor
							: current.mode === "end"
								? current.initial[1] + time - current.anchor
								: time;
					current.last = brushRange(current.mode, current.initial, current.anchor, target, bounds);
					onPreview(current.last);
				}}
				onPointerUp={(e) => {
					const current = drag.current;
					if (!current || current.id !== e.pointerId) return;
					drag.current = undefined;
					track.current!.releasePointerCapture?.(e.pointerId);
					onCommit(current.last);
				}}
				onPointerCancel={() => {
					drag.current = undefined;
					onPreview(undefined);
				}}
				onLostPointerCapture={() => {
					if (drag.current) {
						drag.current = undefined;
						onPreview(undefined);
					}
				}}
			>
				<svg viewBox="0 0 1000 40" preserveAspectRatio="none" aria-hidden="true">
					<path d={overview} />
				</svg>
				<div
					className={css.window}
					data-brush-mode="pan"
					title="Drag to pan the selected range"
					style={{ left: `${percent(from)}%`, width: `${percent(to) - percent(from)}%` }}
				>
					{(["start", "end"] as const).map((edge) => (
						<button
							key={edge}
							className={css.handle}
							data-brush-mode={edge}
							type="button"
							role="slider"
							aria-label={`Range ${edge}`}
							aria-valuemin={edge === "start" ? min : from + MIN_SPAN}
							aria-valuemax={edge === "start" ? to - MIN_SPAN : max}
							aria-valuenow={edge === "start" ? from : to}
							aria-valuetext={dateTime(edge === "start" ? from : to)}
							title={`Drag ${edge}; arrow keys move one hour (Shift: 12 hours)`}
							onKeyDown={(e) => {
								if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"].includes(e.key)) return;
								e.preventDefault();
								const value = edge === "start" ? from : to;
								const delta = (e.key === "ArrowLeft" || e.key === "ArrowDown" ? -1 : 1) * (e.shiftKey ? 12 : 1) * MIN_SPAN;
								const target = e.key === "Home" ? min : e.key === "End" ? max : value + delta;
								onCommit(brushRange(edge, range, value, target, bounds));
							}}
						/>
					))}
				</div>
			</div>
			<div className={css.brushCaption}>Drag to select · Alt + wheel to zoom</div>
		</div>
	);
}
