// The AmPi app: two pages as the original had, Overview (return to desk) and Timeline (fleet spend), over the signed-in
// person's own Roam rows. A session opens in native Coding; this app keeps no reader and no copy of a transcript.
import {
	BACKGROUND_CONTEXT, PI_WORKSPACE, type RequestView, type RolePlaceRow, RolePlaces, type SelectionRow,
	type SessionId, type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { CodingApp } from "@earendil-works/pi-roam/v1/coding";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import {
	type AppProps, type Links, PageConnection, useAction, useHeld, useLinks, useMe,
	useRegistry, useSelection, useWorkspace,
} from "@earendil-works/pi-roam/v1/web";
import { markOf, reasonOf } from "@earendil-works/pi-roam/v1/web/sessions";
import { useEffect, useMemo, useState } from "react";
import { Metrics } from "../metrics/contract.ts";
import { FleetTimeline } from "../overview/FleetTimeline.tsx";
import { ChapterOverview, type NeedsOverview } from "../chapters/contract.ts";
import { ReachOverview } from "../reach/contract.ts";
import { AmpiApp } from "../plugin.ts";
import { InboxLink, REQUESTS, Requests, useRequests } from "./Decision.tsx";
import { arcOf, BoardReports, BoardSessions, deskStatus, directoryOf, overviewOf, reportsOf } from "./directory.ts";
import { Overview } from "./Overview.tsx";
import { Find } from "./Search.tsx";
import { CodingLink } from "./entry.tsx";
import { type BoardAddress, boardRoute } from "./route.ts";
import css from "./board.module.css";

const directory = { under: PI_WORKSPACE, kind: "", containers: false, makes: "", activity: true };
const coding = { kind: "app", app: CodingApp } as const;
const list = ["list"] as const;
const info = ["info"] as const;
const none = [] as const;
const noRequests: readonly RequestView[] = [];
const noWorkers: ReadonlyMap<string, number> = new Map();

function source(links: Links, workspace: WorkspaceId, piece: readonly string[] = []) {
	return links.href({ kind: "workspace", workspace }, { ...coding, piece });
}

type Workers = { counts: ReadonlyMap<string, number>; truncated: boolean; failed: boolean };
const lastWorkers = new WeakMap<object, { key: string; workers: Workers }>();

/** Registered Workers per session: one server call for the whole board, asked again only when `key` changes. */
function useWorkers(key: string, connected: boolean) {
	const hold = useHeld(ReachOverview, {}, none);
	const held = hold.kind === "ready" ? hold.held : undefined;
	const { overlap } = useAction(held);
	const [answer, setAnswer] = useState<Workers | undefined>(() => {
		const cached = connected && held && lastWorkers.get(held.plain);
		return cached && cached.key === key ? cached.workers : undefined;
	});
	useEffect(() => {
		if (!held || !connected) return;
		let current = true;
		void overlap((ctx) => held.plain.workers({}, ctx)).then((reply) => {
			if (!current) return;
			if (reply.kind === "done") {
				const counts = new Map(reply.value.sessions.map((row) => [row.session as string, row.workers]));
				const workers = { counts, truncated: reply.value.truncated, failed: false };
				lastWorkers.set(held.plain, { key, workers });
				setAnswer(workers);
			} else {
				lastWorkers.delete(held.plain);
				setAnswer({ counts: noWorkers, truncated: false, failed: true });
			}
		});
		return () => { current = false; };
	}, [held, connected, key, overlap]);
	return held && answer ? answer : { counts: noWorkers, truncated: false, failed: hold.kind === "failed" || hold.kind === "unavailable" };
}

type Arcs = { answer: NeedsOverview | undefined; failed: boolean };
const lastArcs = new WeakMap<object, { key: string; answer: NeedsOverview }>();

/** Saved Arcs' Needs-you heads for every readable session: one server call, asked again only when `key` changes. */
function useArcs(key: string, connected: boolean): Arcs {
	const hold = useHeld(ChapterOverview, {}, none);
	const held = hold.kind === "ready" ? hold.held : undefined;
	const { overlap } = useAction(held);
	const [answer, setAnswer] = useState<Arcs | undefined>(() => {
		const cached = connected && held && lastArcs.get(held.plain);
		return cached && cached.key === key ? { answer: cached.answer, failed: false } : undefined;
	});
	useEffect(() => {
		if (!held || !connected) return;
		let current = true;
		void overlap((ctx) => held.plain.needs({}, ctx)).then((reply) => {
			if (!current) return;
			if (reply.kind === "done") {
				lastArcs.set(held.plain, { key, answer: reply.value });
				setAnswer({ answer: reply.value, failed: false });
			} else {
				lastArcs.delete(held.plain);
				setAnswer({ answer: undefined, failed: true });
			}
		});
		return () => { current = false; };
	}, [held, connected, key, overlap]);
	return held && answer ? answer : { answer: undefined, failed: hold.kind === "failed" || hold.kind === "unavailable" };
}

/**
 * The original's Arc coverage line (`views/cos/needs.ts` coverageNote) in Roam's terms: what the Arc count did not
 * check. An empty list is no evidence that work finished.
 */
function arcNote(arcs: Arcs, none: boolean): string | undefined {
	if (arcs.failed) return "Saved Arcs could not be read.";
	const read = arcs.answer;
	if (!read) return undefined;
	const parts: string[] = [];
	const built = new Set(read.sessions.map((row) => row.session)).size;
	if (none) parts.push(built ? `Nothing needs you in ${built.toLocaleString()} Session${built === 1 ? "" : "s"} with a saved Arc.` : "No saved Arc yet.");
	// Counted from the saved copy, but nobody looked for newer messages: freshness unknown, never "up to date".
	const unchecked = read.notRunning + read.unanswered;
	if (unchecked) parts.push(`${unchecked.toLocaleString()} Session${unchecked === 1 ? "" : "s"} not checked for newer messages.`);
	const stale = read.sessions.filter((row) => row.stale === true).length;
	if (stale) parts.push(`${stale.toLocaleString()} Arc${stale === 1 ? " is" : "s are"} out of date. New messages may have answered the requests.`);
	if (read.truncated) parts.push("Only the first 100 Sessions or 500 saved Arcs were read.");
	return parts.join(" ") || undefined;
}

function Desk({ route }: Pick<AppProps<BoardAddress>, "route">) {
	// Start the directory, Selection and method grants together. The first Timeline page reads alongside Teams.
	const directoryHold = useHeld(RolePlaces, directory, list);
	const places: readonly RolePlaceRow[] = directoryHold.kind === "ready" ? directoryHold.held.data.list.rows : none;
	useHeld(Metrics, {}, none);
	const links = useLinks();
	const pi = useWorkspace(PI_WORKSPACE, info);
	const connection = useRegistry(PageConnection);
	const connected = connection === undefined || connection === "connected";
	const { value: address, inner, go } = route;
	const [query, search] = useState("");
	const [project, choose] = useState<WorkspaceId>();
	const { projects, sessions: known } = useMemo(() => directoryOf(places), [places]);
	const active = projects.find((row) => row.workspace === project);
	const selection = useSelection(BoardSessions, { workspace: PI_WORKSPACE, screen: "hc.ampi.desk" });
	const sessions: readonly SelectionRow<WorkspaceId>[] = selection.kind === "ready" ? selection.rows : none;
	const inbox = useRequests(connected);
	const requests = inbox.page?.rows ?? noRequests;
	// A Worker appears while its session works: ask again when the set of sessions or of working ones changes.
	const key = useMemo(() => sessions.map((row) => `${row.row}${row.attention === "working" ? "*" : ""}`).sort().join(), [sessions]);
	const workers = useWorkers(key, connected && selection.kind === "ready");
	const arcs = useArcs(key, connected && selection.kind === "ready");
	const arc = useMemo(() => arcOf(arcs.answer?.sessions ?? none), [arcs.answer]);
	const reportHold = useSelection(BoardReports, { workspace: PI_WORKSPACE, screen: "hc.ampi.desk" });
	const reportRows = reportHold.kind === "ready" ? reportHold.rows : none;
	const reports = useMemo(() => reportsOf(reportRows), [reportRows]);
	const model = useMemo(
		() => overviewOf({
			sessions, places, requests, workers: workers.counts, arc: arc.counts, arcHeads: arc.heads, reports,
			project: active, query, markOf, reasonOf,
		}),
		[sessions, places, requests, workers.counts, arc, reports, active, query],
	);
	const unread = useMemo(() => new Set(sessions.filter((row) => deskStatus(row, markOf) === "unread").map((row) => row.row)), [sessions]);
	const leads = useMemo(() => {
		const map = new Map<SessionId, ConversationKey>();
		for (const row of sessions) {
			const main = row.summary?.main;
			if (typeof main === "string") map.set(row.row as string as SessionId, main as ConversationKey);
		}
		return map;
	}, [sessions]);
	// Read before the early return, so a not-ready page still uses what it follows.
	const root = pi.kind === "ready" ? pi.held.data.info.workspace : undefined;
	if (directoryHold.kind !== "ready") return (
		<p role="status">{directoryHold.kind === "loading" ? "Loading projects and sessions…" : "Session directory unavailable."}</p>
	);
	const place = active?.workspace ?? root;
	const start = place ? source(links, place, ["~new", place]) : undefined;
	// A real address on each link, so a new tab and the phone's Back work; a plain press moves in place.
	const page = (value: BoardAddress) =>
		root ? links.href({ kind: "workspace", workspace: root }, { kind: "app", app: AmpiApp, piece: boardRoute.format(value) }) : undefined;
	const notes: string[] = [];
	if (!connected) notes.push("Offline: these rows may be old.");
	if (selection.kind === "ready" && selection.moreAfter) notes.push("More Sessions are in scope than are loaded.");
	if (inbox.failed) notes.push("Inbox requests could not be read.");
	else if (inbox.page?.next !== undefined) notes.push(`Only the first ${REQUESTS} Inbox requests are matched to Sessions.`);
	if (workers.failed) notes.push("Subagent counts could not be read, so Teams may be empty.");
	else if (workers.truncated) notes.push("Subagent counts cover the 100 most recent Sessions.");
	const more = selection.kind === "ready" && selection.moreAfter ? selection.more : undefined;
	// FleetTimeline says which changes Back undoes (unit, Team mode, window) and which replace (range commits).
	const timelineChange = (next: readonly string[], { replace }: { replace: boolean }) =>
		(replace ? route.replace : route.go)("timeline", next);
	const findField = <Find rows={places} value={query} onChange={search} />;
	const filters = (
		<div className={css.filters}>
			{projects.length > 0 && (
				<label className={css.scope}>
					<span className={css.hidden}>Project</span>
					<select data-ampi-project="" aria-label="Project" value={active?.workspace ?? ""}
						onChange={(event) => choose(projects.find((row) => row.workspace === event.currentTarget.value)?.workspace)}>
						<option value="">All projects ({projects.length})</option>
						{projects.map((row) => (
							<option key={row.workspace} value={row.workspace}>
								{row.name || "Untitled project"}
								{row.path.length > 2 && ` · ${row.path.slice(1, -1).map((part) => part.name).join(" / ")}`}
							</option>
						))}
					</select>
				</label>
			)}
			{findField}
			{active && <a href={source(links, active.workspace)}>Open project in Coding →</a>}
		</div>
	);
	return (
		<>
			<nav className={css.pages} aria-label="AmPi pages">
				{(["overview", "timeline"] as const).map((value) => (
					<a key={value} data-ampi-page={value} aria-current={address === value ? "page" : undefined}
						href={page(value)}
						onClick={(event) => {
							if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
							event.preventDefault();
							go(value);
						}}>
						{value === "overview" ? "Overview" : "Timeline"}
					</a>
				))}
				{start && <a data-ampi-start="" href={start}>+ Start session</a>}
			</nav>
			<FleetTimeline active={address === "timeline"} rows={places} unread={unread} leads={leads} value={inner} onChange={timelineChange} />
			{address === "overview" && (
				<>
					{selection.kind !== "ready" ? (
						<p role="status">{selection.kind === "loading" ? "Reading Sessions…" : "Session activity unavailable."}</p>
					) : (
						<Overview model={model} notes={notes} timeline={page("timeline")} openTimeline={() => go("timeline")}
							requests={<Requests {...inbox} />} requestCount={inbox.page?.rows.length}
							inboxLink={<InboxLink page={inbox.page} />} filters={filters}
							arcNote={arcNote(arcs, !model.needs.some((row) => row.source === "arc"))}
							fresh={!known.length && !query && !active ? place : undefined}
							start={query ? undefined : start} filtered={Boolean(query || active)} />
					)}
					{more && <button type="button" className={css.more} data-ampi-more="" onClick={() => void more(BACKGROUND_CONTEXT).catch(() => undefined)}>Load more Sessions in scope</button>}
				</>
			)}
		</>
	);
}

export function Board({ route, focus }: AppProps<BoardAddress>) {
	const me = useMe();
	return <PersonBoard key={me?.kind === "person" ? me.person : ""} route={route} focus={focus} />;
}

function PersonBoard({ route, focus }: Pick<AppProps<BoardAddress>, "route" | "focus">) {
	const connection = useRegistry(PageConnection);
	const connected = connection === undefined || connection === "connected";
	return (
		<div className={css.board} data-ampi-board="">
			<div className={css.rail} data-ampi-scroll="">
				<div className={css.column}>
				{/* Back to the place the app was opened at (a session in Coding): above the pages, and there while they load. */}
				<CodingLink className={css.back} focus={focus} />
				{!connected && <p className={css.offline} role="status">Offline · activity may be stale</p>}
				<Desk route={route} />
				</div>
			</div>
		</div>
	);
}
