// The return-to-desk model (apps/ampi Overview, O1) over Roam's own rows: one Selection for every in-scope session
// with its run summary and the reader's read mark, the role-place rows for names and projects, the native Inbox's
// actionable requests and one worker-count aggregate. Pure: the page holds the data, this file only arranges it.
// A project's recent activity includes visible sessions below it, never another project with the same name.
import {
	anyOf, attention, type EpochMs, type RequestView, type ThingId, type RolePlaceRow, type SelectionRow, touchedWithin, type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { WidgetKind } from "@earendil-works/pi-roam/v1/html-widgets";
import { DocumentKind } from "@earendil-works/pi-roam/v1/markdown-documents";
import { ReadAt, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
// Type only: this file stays server-safe (the server registers `BoardSessions`); the page passes native `markOf`.
import type { RowStatus, SessionStatus } from "@earendil-works/pi-roam/v1/web/sessions";
import { ampiPlugin } from "../plugin.ts";

/** The fleet scope (apps/ampi D15) and the metrics index's retention: 96 hours. */
export const SCOPE_MS = 96 * 3_600_000;

/**
 * Every session below Pi that is in scope: active within 96 hours, or asking something of its viewers now (working,
 * flagged, failed). One native aggregate: each row carries the session summary (`run`, `reason`, `busy`,
 * `answeredAt`, `main`) and the viewer's marks (`pi.sessions.read-at`), so the page reads no session one by one.
 */
export const BoardSessions = ampiPlugin.selection("board-sessions", {
	kinds: [SessionWorkspace],
	depth: "below",
	where: anyOf(touchedWithin(SCOPE_MS), attention("working", "needs-you", "failed")),
	sort: [{ by: "touchedAt", dir: "desc" }],
});

/**
 * Every Markdown document and HTML widget the person can see anywhere below Pi, inside sessions too, newest activity
 * first: one native list for all rows. A row's `parent` is the workspace it lives in, so the newest per session is
 * the first row with that parent.
 */
export const BoardReports = ampiPlugin.selection("board-reports", {
	kinds: [DocumentKind, WidgetKind],
	depth: "everything",
	sort: [{ by: "touchedAt", dir: "desc" }],
});

/** What a session's saved Arcs say beyond their count (`arcOf`); `stale` only when a worker checked and found newer entries. */
export type ArcHead = { oldestAt: number | undefined; stale: boolean };

/**
 * Per session, from `ChapterOverview.needs` rows (one per conversation with a saved Arc): the summed Needs-you count
 * and its head. A model's reading of the transcript, never a native signal.
 */
export function arcOf(rows: readonly { session: string; needs: number; oldestAt: string | null; stale: boolean | null }[]) {
	const counts = new Map<string, number>();
	const heads = new Map<string, ArcHead>();
	for (const row of rows) {
		if (row.needs <= 0) continue;
		counts.set(row.session, (counts.get(row.session) ?? 0) + row.needs);
		const at = row.oldestAt ? Date.parse(row.oldestAt) : Number.NaN;
		const old = heads.get(row.session);
		const oldest = [old?.oldestAt, Number.isFinite(at) ? at : undefined].filter((n) => n !== undefined);
		heads.set(row.session, { oldestAt: oldest.length ? Math.min(...oldest) : undefined, stale: (old?.stale ?? false) || row.stale === true });
	}
	return { counts, heads };
}

/** A session's newest report: the thing and its kind, opened in its native viewer. */
export type Report = { thing: ThingId; kind: "document" | "widget"; name: string };

/** The newest document or widget per workspace, from `BoardReports` rows (already newest first). */
export function reportsOf(rows: readonly Pick<SelectionRow<ThingId>, "row" | "kind" | "name" | "parent">[]) {
	const reports = new Map<string, Report>();
	for (const row of rows) {
		if (reports.has(row.parent)) continue;
		const kind = row.kind === DocumentKind.name ? "document" : row.kind === WidgetKind.name ? "widget" : undefined;
		if (kind) reports.set(row.parent, { thing: row.row, kind, name: row.name });
	}
	return reports;
}

function touched(row: RolePlaceRow) {
	return row.activity?.touchedAt || row.activity?.madeAt || 0;
}

export function directoryOf(rows: readonly RolePlaceRow[]) {
	const projects = rows.filter((row) => row.kind === Project.name);
	const latest = new Map<WorkspaceId, number>(projects.map((row) => [row.workspace, touched(row)]));
	const sessions = rows.filter((row) => row.kind === SessionWorkspace.name);
	for (const session of sessions) {
		for (const { workspace } of session.path) {
			const previous = latest.get(workspace);
			if (previous !== undefined && previous < touched(session)) latest.set(workspace, touched(session));
		}
	}
	sessions.sort((a, b) => touched(b) - touched(a));
	projects.sort((a, b) => (latest.get(b.workspace) ?? 0) - (latest.get(a.workspace) ?? 0));
	return { projects, sessions };
}

export function filterSessions(rows: readonly RolePlaceRow[], project: RolePlaceRow | undefined, query: string) {
	const term = query.trim().toLowerCase();
	return rows.filter(
		(row) =>
			(!project || row.path.some((p) => p.workspace === project.workspace)) &&
			(!term || row.name.toLowerCase().includes(term) || row.path.some((p) => p.name.toLowerCase().includes(term))),
	);
}

/**
 * A row's status on the desk: native `markOf`, with one stated deviation. A session the person never opened has no
 * read mark, and the native rule never calls it unread; here it is unread once it has a final answer (`answeredAt`
 * above 0), because agents start sessions their owner never opened and those are what a return to the desk must
 * surface. A session without an answer stays idle.
 */
export function deskStatus(row: RowStatus, markOf: (row: RowStatus) => SessionStatus): SessionStatus {
	const status = markOf(row);
	if (status !== "idle" || typeof row.marks[ReadAt.name] === "number") return status;
	const answered = row.summary?.answeredAt;
	return typeof answered === "number" && answered > 0 ? "unread" : "idle";
}

/** Why a row is in Needs you. Only `request` is a decision; `flag` and `arc` never are. */
export type NeedSource = "request" | "run" | "flag" | "arc";

/** One session as a card shows it. `why` is the row's second text in the card it sits in. */
export type BoardRow = {
	session: WorkspaceId;
	title: string;
	place: string;
	touchedAt: EpochMs;
	/** `deskStatus`: failed, working, unread (an answer newer than the read mark, or any answer and no mark), idle. */
	status: SessionStatus;
	run: string | undefined;
	reason: string | undefined;
	busy: number;
	workers: number;
	main: string | undefined;
	requests: readonly RequestView[];
	arc: number;
	report: Report | undefined;
	why: string;
	source?: NeedSource;
};

export type OverviewInput = {
	sessions: readonly SelectionRow<WorkspaceId>[];
	places: readonly RolePlaceRow[];
	requests: readonly RequestView[];
	workers: ReadonlyMap<string, number>;
	/** Open "Needs you" items per session from a built Arc: a model's reading, never a native signal. */
	arc?: ReadonlyMap<string, number>;
	/** Per session with Arc needs: the oldest open item's time (the original's sort key) and whether new entries came after. */
	arcHeads?: ReadonlyMap<string, ArcHead>;
	/** The newest report per session (`reportsOf`). */
	reports?: ReadonlyMap<string, Report>;
	project?: RolePlaceRow | undefined;
	query?: string;
	/** Native `markOf` and `reasonOf` from `@earendil-works/pi-roam/v1/web/sessions`: one rule for every session list. */
	markOf: (row: RowStatus) => SessionStatus;
	reasonOf: (row: RowStatus) => string | undefined;
};

const text = (value: unknown) => (typeof value === "string" && value ? value : undefined);
const requestTitle = (view: RequestView) => (typeof view.title === "string" && view.title) || view.description || view.type;
const plural = (n: number, word: string) => `${n.toLocaleString()} ${word}${n === 1 ? "" : "s"}`;
const newest = (a: BoardRow, b: BoardRow) => b.touchedAt - a.touchedAt || (a.session < b.session ? -1 : 1);

/**
 * The Overview's cards, in their order: Needs you, Running now, Teams, Quiet not marked finished. The axes stay
 * separate: a session can be running and need its owner, and idle never means done.
 */
export function overviewOf(input: OverviewInput) {
	const places = new Map(input.places.map((row) => [row.workspace, row]));
	const asks = Map.groupBy(
		// A request raised in a session's workspace without an origin conversation still belongs to that session.
		input.requests.filter((view) => view.outcome === null),
		(view) => (view.conversation?.session ?? view.workspace) as string,
	);
	const term = (input.query ?? "").trim().toLowerCase();
	const rows: BoardRow[] = [];
	for (const row of input.sessions) {
		const at = places.get(row.row);
		const path = at?.path.slice(0, -1) ?? [];
		if (input.project && !path.some((step) => step.workspace === input.project!.workspace)) continue;
		const title = at?.name || row.name || "Untitled session";
		if (term && !title.toLowerCase().includes(term) && !path.some((step) => step.name.toLowerCase().includes(term))) continue;
		const busy = row.summary?.busy;
		rows.push({
			session: row.row,
			title,
			place: path.map((step) => step.name).filter(Boolean).join(" / ") || "Global",
			touchedAt: row.touchedAt,
			status: deskStatus(row, input.markOf),
			run: text(row.summary?.run),
			reason: input.reasonOf(row),
			busy: typeof busy === "number" ? busy : 0,
			workers: input.workers.get(row.row) ?? 0,
			main: text(row.summary?.main),
			requests: (asks.get(row.row) ?? []).toSorted((a, b) => a.raisedAt - b.raisedAt),
			arc: input.arc?.get(row.row) ?? 0,
			report: input.reports?.get(row.row),
			why: "",
		});
	}
	rows.sort(newest);
	const attentionOf = new Map(input.sessions.map((row) => [row.row, row.attention]));
	// Explicit asks first (the oldest waits longest), then failed runs, then flags, then a model's reading.
	const needs: BoardRow[] = [];
	const asked = rows.filter((row) => row.requests.length);
	asked.sort((a, b) => a.requests[0]!.raisedAt - b.requests[0]!.raisedAt);
	for (const row of asked) {
		const more = row.requests.length - 1;
		needs.push({ ...row, source: "request", why: `Request: ${requestTitle(row.requests[0]!)}${more ? ` · ${more} more` : ""}` });
	}
	const taken = new Set(needs.map((row) => row.session));
	const add = (source: NeedSource, keep: (row: BoardRow) => boolean, why: (row: BoardRow) => string) => {
		for (const row of rows) {
			if (taken.has(row.session) || !keep(row)) continue;
			taken.add(row.session);
			needs.push({ ...row, source, why: why(row) });
		}
	};
	add("run", (row) => row.status === "failed", (row) => `Run failed${row.reason ? `: ${row.reason}` : ""}`);
	add("flag", (row) => attentionOf.get(row.session) === "needs-you", () => "Flagged by the session, not a request");
	// The original's Arc order: the oldest open item first (`views/cos/needs.ts` arcNeedsRows); its words, too.
	const oldest = (row: BoardRow) => input.arcHeads?.get(row.session)?.oldestAt ?? Infinity;
	for (const row of rows.filter((r) => !taken.has(r.session) && r.arc > 0).sort((a, b) => oldest(a) - oldest(b))) {
		taken.add(row.session);
		const stale = input.arcHeads?.get(row.session)?.stale ? " · Arc out of date" : "";
		needs.push({ ...row, source: "arc", why: `Arc: ${row.arc.toLocaleString()} need you${stale}` });
	}
	const running = rows
		.filter((row) => row.status === "working")
		.map((row) => ({ ...row, why: row.busy > 1 ? `Working · ${row.busy} conversations busy` : "Working" }));
	// The original Teams row: its badges (here the Worker count) beside a team reason; Roam names no Team, so the
	// reason is the role.
	const teams = rows.filter((row) => row.workers > 0).map((row) => ({ ...row, why: "Has subagents" }));
	const quiet = rows
		.filter((row) => row.status !== "working" && !taken.has(row.session))
		.map((row) => ({
			...row,
			why:
				row.status === "unread" ? "New answer, not read"
				: row.run === "stopped" ? `Stopped${row.reason ? `: ${row.reason}` : ""}`
				: "No completion signal",
		}));
	return { rows, unread: rows.filter((row) => row.status === "unread").length, needs, running, teams, quiet };
}
