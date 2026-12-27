// A snapshot of the server's hourly index. Opening a lane never starts or follows a session worker.
import { type RolePlaceRow, type SessionId, sessionOf } from "@earendil-works/pi-roam/v1";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { useMainConversation, useSessionAgent } from "@earendil-works/pi-roam/v1/web/sessions";
import { CodingApp } from "@earendil-works/pi-roam/v1/coding";
import {
	PageConnection,
	type Links,
	useAction,
	useHeld,
	useLinks,
	useRegistry,
	useWorkspace,
} from "@earendil-works/pi-roam/v1/web";
import { useEffect, useMemo, useRef, useState } from "react";
import { MAX_ERRORS, Metrics, type MetricBucket, type TimelineResult } from "../metrics/contract.ts";
import { useSessionSide } from "@earendil-works/pi-roam/v1/web/transcript";
import { usage } from "../side/predictions.ts";
import css from "./spend.module.css";

type Props = { rows: readonly RolePlaceRow[] };
type UsageRow = Pick<RolePlaceRow, "workspace" | "name" | "activity">;
type Scope = { rows: readonly UsageRow[]; session?: SessionId };
type Unit = "Tokens" | "Dollars";
const spans = [96, 48, 24, 12] as const;
const hour = 3_600_000;
const labels = { working: "Working", "needs-you": "Flagged", failed: "Failed", none: "" };
const pageSize = 64;
const clock = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });

function cell() {
	return { value: 0, usage: 0, costs: 0, errors: 0, source: undefined as MetricBucket | undefined };
}
type Cell = ReturnType<typeof cell>;
function add(cell: Cell, b: MetricBucket, unit: Unit) {
	cell.value += unit === "Tokens" ? b.input + b.output + b.cacheRead + b.cacheWrite : b.cost;
	cell.usage += b.usageCount;
	cell.costs += b.costCount;
	cell.errors += b.errors;
	if (!cell.source || cell.source.at < b.at || (cell.source.at === b.at && cell.source.entry < b.entry))
		cell.source = b;
}

// Each indexed bucket contributes once to the fleet, once to its session, once to its conversation.
function lane() {
	return { total: cell(), bins: Array.from({ length: 12 }, cell) };
}
type Lane = ReturnType<typeof lane>;
export function spendOf(rows: Scope["rows"], result: TimelineResult, unit: Unit, hours: number) {
	const start = Math.max(result.from, result.to - hours * hour);
	const width = (result.to - start) / 12;
	const sessions = new Map(
		rows.map((row) => [
			sessionOf(row.workspace),
			{ row, combined: lane(), children: new Map<string, Lane>() },
		]),
	);
	const total = cell();
	let peak = 0;
	for (const b of result.buckets) {
		const group = sessions.get(b.session);
		if (!group || b.at < start || b.at > result.to || width <= 0) continue;
		const index = Math.min(11, Math.max(0, Math.floor((b.at - start) / width)));
		const child = group.children.get(b.conversation) ?? lane();
		group.children.set(b.conversation, child);
		for (const series of [group.combined, child]) {
			add(series.total, b, unit);
			add(series.bins[index]!, b, unit);
		}
		add(total, b, unit);
		peak = Math.max(peak, group.combined.bins[index]!.value);
	}
	// Never infer an error entry from a bucket count: its newest event may be unrelated.
	const errors = result.errors
		.flatMap((error) => {
			const session = sessions.get(error.session);
			return session && error.at >= start && error.at <= result.to ? [{ error, row: session.row }] : [];
		})
		.sort((a, b) => b.error.at - a.error.at);
	const groups = [...sessions.values()].filter((g) => g.children.size);
	return { groups, errors, peak, total, start, missing: sessions.size - groups.length };
}

function amount(bin: Cell, unit: Unit) {
	if (!(unit === "Tokens" ? bin.usage : bin.costs)) return "—";
	const value =
		unit === "Dollars"
			? bin.value > 0 && bin.value < 0.01
				? "<$0.01"
				: `$${bin.value.toFixed(2)}`
			: bin.value.toLocaleString();
	return unit === "Dollars" && bin.costs < bin.usage ? `${value} + ?` : value;
}

const info = ["info"] as const;

/** One session, including every indexed conversation. The workspace supplies the live title, not a guessed role. */
export function SessionUsage({ session }: { session: SessionId }) {
	const hold = useWorkspace(session, info);
	const place = hold.kind === "ready" ? hold.held.data.info : undefined;
	return (
		<section aria-label="Session usage" className={`${css.spend} ${css.session}`}>
			{place?.present && place.workspace === session && place.kind === SessionWorkspace.name ? (
				<Chart key={session} rows={[place]} session={session} />
			) : (
				<p role="status">{hold.kind === "loading" ? "Opening session…" : "Session unavailable."}</p>
			)}
		</section>
	);
}

function Chart({ rows: all, session }: Scope) {
	const [offset, move] = useState(0);
	const start = offset < all.length ? offset : 0;
	const current = useMemo(() => all.slice(start, start + pageSize), [all, start]);
	// An activity reorder within the same page should not trigger a network read.
	const key = JSON.stringify(current.map((row) => row.workspace).sort());
	const [unit, choose] = useState<Unit>("Tokens");
	const [span, cycle] = useState(session ? spans.indexOf(24) : 0);
	const [attempt, retry] = useState(0);
	const connection = useRegistry(PageConnection);
	const connected = connection === undefined || connection === "connected";
	return (
		<>
			<div className={css.controls}>
				<div>
					{(["Tokens", "Dollars"] as const).map((label) => (
						<button type="button" key={label} aria-pressed={label === unit} onClick={() => choose(label)}>
							{label}
						</button>
					))}
				</div>
				<button type="button" title="Cycle window" onClick={() => cycle((span + 1) % spans.length)}>
					{spans[span]} h
				</button>
				<button type="button" disabled={!connected} onClick={() => retry((a) => a + 1)}>
					Refresh
				</button>
			</div>
			{all.length > pageSize && (
				<div className={css.controls}>
					<button type="button" disabled={!start} onClick={() => move(start - pageSize)}>
						Previous
					</button>
					<small>
						Sessions {start + 1}–{start + current.length} of {all.length}
					</small>
					<button
						type="button"
						disabled={start + pageSize >= all.length}
						onClick={() => move(start + pageSize)}
					>
						Next
					</button>
				</div>
			)}
			{!connected ? (
				<p role="status">Reconnect to read indexed usage.</p>
			) : !current.length ? (
				<p>No visible sessions.</p>
			) : (
				<Read key={`${key}:${attempt}`} rows={current} session={session} hours={spans[span]!} unit={unit} />
			)}
		</>
	);
}

type PlotProps = Scope & { hours: number; unit: Unit };
function Read(props: PlotProps) {
	const hold = useHeld(Metrics, {}, []);
	const area = useSessionSide()?.area;
	const session = props.session;
	const held = hold.kind === "ready" ? hold.held : undefined;
	const { overlap } = useAction(held);
	// This component is keyed by the authorized set, not by unit, expansion or time window.
	const [sessions] = useState<SessionId[]>(() => props.rows.map((row) => sessionOf(row.workspace)));
	type Answer = { grant: object; result?: TimelineResult };
	const [answer, setAnswer] = useState<Answer>();
	// A warm hold may be ready on mount, when React can replay the subscription.
	// One request per keyed page and grant; Refresh and the next page each mount their own Read.
	const request = useRef<{ grant: object; reply: Promise<Answer> } | undefined>(undefined);
	useEffect(() => {
		if (!held) {
			request.current = undefined;
			return;
		}
		if (request.current?.grant !== held) {
			const reply = (async (): Promise<Answer> => {
				const predicted = session && await usage.take(area, held.plain, session);
				if (predicted) return { grant: held, result: predicted };
				const response = await overlap((ctx) => held.plain.timeline({ sessions }, ctx));
				return response.kind === "done" ? { grant: held, result: response.value } : { grant: held };
			})();
			request.current = { grant: held, reply };
		}
		let active = true;
		void request.current.reply.then((value) => {
			if (active) setAnswer(value);
		});
		return () => {
			active = false;
		};
	}, [area, held, overlap, session, sessions]);
	if (hold.kind === "failed" || hold.kind === "unavailable")
		return <p role="status">Usage index unavailable. See last activity instead.</p>;
	if (!held || answer?.grant !== held) return <p role="status">Reading usage index…</p>;
	if (!answer.result) return <p role="alert">Index read failed. Try Refresh.</p>;
	return <SpendPlot {...props} result={answer.result} />;
}

function SpendPlot({ rows, session, hours, unit, result }: PlotProps & { result: TimelineResult }) {
	const links = useLinks();
	const { groups, errors, peak, total, start, missing } = useMemo(
		() => spendOf(rows, result, unit, hours),
		[rows, result, unit, hours],
	);
	const props = { links, peak, unit };
	return (
		<>
			<p>
				<strong>
					{amount(total, unit)} {unit === "Tokens" ? "tokens" : "USD"}
				</strong>{" "}
				· snapshot <time title={new Date(result.to).toLocaleString()}>{clock.format(result.to)}</time>
			</p>
			{result.truncated && (
				<p role="status">Partial index result · read limit reached. Totals may omit records.</p>
			)}
			{missing > 0 && (
				<p>
					{missing} {missing === 1 ? "session" : "sessions"} without usage bands.
				</p>
			)}
			{(errors.length > 0 || result.errorsTruncated) && (
				<ErrorList errors={errors} truncated={result.errorsTruncated} links={links} />
			)}
			{groups.length > 0 && (
				<>
					<small>Dot = no indexed event · 0 = reported zero · ? = missing figures</small>
					<details className={css.note}>
						<summary>
							Coverage · {total.usage} usage records · {total.costs} cost records
						</summary>
						Only observed sessions contribute; the index can lag. Hourly aggregates use their latest event.{" "}
						{hours < 96 && "The first hour may include earlier usage. "}Tokens include cache reads and writes.{" "}
						{session ? "Lanes share the session scale." : "The scale is shared across sessions."}{" "}
						Prices are reported USD. Select a band to open its latest entry in Coding.
					</details>
					<div className={css.plot}>
						<div className={css.axis}>
							<time title={new Date(start).toLocaleString()}>{hours}h ago</time>
							<span>{(hours * 3) / 4}h</span>
							<span>{hours / 2}h</span>
							<span>{hours / 4}h</span>
							<time title={new Date(result.to).toLocaleString()}>End</time>
						</div>
						{groups.map(({ row, combined, children }) => (
							<Session
								key={row.workspace}
								{...props}
								row={row}
								session={session}
								combined={combined}
								conversations={children}
							/>
						))}
					</div>
				</>
			)}
		</>
	);
}

const errorTime = new Intl.DateTimeFormat(undefined, {
	month: "short",
	day: "numeric",
	hour: "numeric",
	minute: "2-digit",
});
function ErrorList({
	errors,
	truncated,
	links,
}: {
	errors: ReturnType<typeof spendOf>["errors"];
	truncated: boolean;
	links: Links;
}) {
	const [open, toggle] = useState(false);
	if (!errors.length)
		return <p role="status">Error history incomplete. No exact links available in this window.</p>;
	return (
		<section className={css.errors} aria-label="Recorded errors">
			<button type="button" aria-expanded={open} onClick={() => toggle(!open)}>
				Recorded errors · {errors.length}
				{truncated && " · partial"} <span aria-hidden="true">{open ? "▴" : "▾"}</span>
			</button>
			{open && (
				<>
					<small>
						Newest first · opens the error itself, not the band’s latest entry.
						{truncated && ` The index limits this list to ${MAX_ERRORS} errors and may omit records.`}
					</small>
					<div className={css.errorList}>
						{errors.map(({ row, error }) => (
							<a key={`${error.session}:${error.conversation}:${error.entry}`} href={entryHref(links, error)}>
								<bdi>{row.name || "Untitled session"}</bdi>
								<span>
									<time dateTime={new Date(error.at).toISOString()}>{errorTime.format(error.at)}</time> ·
									conversation {error.conversation} · #{error.entry} ↗
								</span>
							</a>
						))}
					</div>
				</>
			)}
		</section>
	);
}

type TrackProps = { links: Links; peak: number; unit: Unit };
function Session({
	row,
	session,
	combined,
	conversations,
	...props
}: TrackProps & { row: UsageRow; session?: SessionId; combined: Lane; conversations: Map<string, Lane> }) {
	const [open, toggle] = useState(false);
	const title = row.name || "Untitled session";
	const attention = row.activity && labels[row.activity.attention];
	return (
		<div className={css.group}>
			<button
				type="button"
				aria-expanded={open}
				className={css.caption}
				onClick={() => toggle(!open)}
				title={title}
			>
				<bdi>
					{open ? "▾" : "▸"} {title}
				</bdi>
				<strong>{amount(combined.total, props.unit)}</strong>
			</button>
			{attention && <small>{attention} now</small>}
			<Track {...props} data={combined} title={title} />
			{open && (session ? (
				<SessionLanes {...props} session={session} conversations={conversations} title={title} />
			) : (
				<Lanes {...props} conversations={conversations} title={title} />
			))}
		</div>
	);
}

type LaneProps = TrackProps & { title: string; conversations: Map<string, Lane> };
const roster = ["subagents", "archivedSubagents"] as const;

// Read only the selected session's existing roster. A non-main conversation isn't necessarily a worker.
function SessionLanes({ session, ...props }: LaneProps & { session: SessionId }) {
	const leader = useMainConversation(session);
	const agent = useSessionAgent(session, roster);
	const roles = new Map<string, string>();
	if (agent.kind === "ready") {
		for (const key of roster) {
			for (const worker of agent.held.data[key].rows) {
				const role = key === "subagents" ? "Subagent" : "Archived subagent";
				roles.set(worker.conversation, worker.name ? `${role} · ${worker.name}` : role);
			}
		}
	}
	if (leader.kind === "ready") roles.set(leader.main, "Main agent");
	return <Lanes {...props} roles={roles} />;
}

function Lanes({ conversations, title, roles, ...props }: LaneProps & { roles?: Map<string, string> }) {
	return Array.from(conversations, ([id, data]) => (
		<div key={id} className={css.child}>
			<div className={css.caption}>
				<span>Conversation {id}{roles?.has(id) && <bdi> · {roles.get(id)}</bdi>}</span>
				<strong>{amount(data.total, props.unit)}</strong>
			</div>
			<Track {...props} data={data} title={title} />
		</div>
	));
}

function entryHref(links: Links, source: Pick<MetricBucket, "session" | "conversation" | "entry">) {
	return links.href(
		{ kind: "workspace", workspace: source.session },
		{ kind: "app", app: CodingApp, piece: ["~c", source.conversation, "~entry", String(source.entry)] },
	);
}

function Track({ links, data, peak, unit, title }: TrackProps & { data: Lane; title: string }) {
	return (
		<div className={css.track}>
			{data.bins.map((bin, index) => {
				const b = bin.source;
				if (!b)
					return (
						<span className={css.gap} key={index} aria-hidden="true">
							·
						</span>
					);
				const partial = unit === "Tokens" ? !bin.usage : !bin.costs || bin.costs < bin.usage;
				const caption = `${title} · ${amount(bin, unit)} ${unit.toLowerCase()} · ${bin.usage} usage records, ${bin.costs} cost records · ${bin.errors} recorded errors · latest: ${new Date(b.at).toLocaleString()} · conversation ${b.conversation} · #${b.entry}`;
				return (
					<a
						key={index}
						aria-label={caption}
						title={caption}
						data-partial={partial}
						href={entryHref(links, b)}
					>
						{bin.value > 0 && <i style={{ height: `${Math.max(8, (100 * bin.value) / peak)}%` }} />}
						{(partial || bin.value === 0) && (
							<span className={css.marker} aria-hidden="true">
								{partial ? "?" : "0"}
							</span>
						)}
					</a>
				);
			})}
		</div>
	);
}
