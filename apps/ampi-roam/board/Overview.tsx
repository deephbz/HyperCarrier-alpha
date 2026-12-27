// The return-to-desk page (apps/ampi Overview, top task T1): what needs the owner and why, what runs, which sessions
// lead Workers and what went quiet, newest first. Every row opens native Coding at its session, as Coding's rail does;
// the Rarebit pane places itself there (side/Rarebit.tsx RarebitPlacement), so a closed pane stays closed and a phone
// lands on Chat.
// Read state is Roam's own (the person's read mark against the newest final answer), on every device alike.
import type { WorkspaceId } from "@earendil-works/pi-roam/v1";
import { CodingApp } from "@earendil-works/pi-roam/v1/coding";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { useLinks, usePreHold } from "@earendil-works/pi-roam/v1/web";
import { SessionMark, TimeAgo } from "@earendil-works/pi-roam/v1/web/sessions";
import { type ReactNode, useState } from "react";
import { reportsPiece } from "../side/Reports.tsx";
import { prepareCoding } from "./ahead.ts";
import type { BoardRow, overviewOf } from "./directory.ts";
import { FirstUse } from "./FirstUse.tsx";
import css from "./board.module.css";

const PAGE = 12;
const coding = { kind: "app", app: CodingApp } as const;
const plural = (n: number, word: string) => `${n.toLocaleString()} ${word}${n === 1 ? "" : "s"}`;

function Card({ id, title, rows, empty, note, lead, count, action }: {
	id: "needs" | "running" | "teams" | "quiet"; title: string; rows: readonly BoardRow[]; empty: string; note?: string | undefined;
	/** Rows before the Session rows (the Inbox requests), counted in `count`. */
	lead?: ReactNode; count?: number; action?: ReactNode;
}) {
	const links = useLinks();
	const preHold = usePreHold();
	const [page, turn] = useState(0);
	const start = Math.min(page * PAGE, Math.max(0, Math.ceil(rows.length / PAGE) - 1) * PAGE);
	return (
		<section className={css.card} data-card={id} aria-label={title}>
			<div className={css.cardHead}>
				<h2>{title} <small>{(count ?? rows.length).toLocaleString()}</small></h2>
				{action}
			</div>
			{lead}
			{!rows.length ? (!count && empty && <p>{empty}</p>) : (
				// A short last page keeps the pager where it was.
				<div style={{ minHeight: `calc(${Math.min(PAGE, rows.length)} * var(--ampi-row))` }}>
					{rows.slice(start, start + PAGE).map((row) => (
						<div key={row.session} className={css.line32}>
						<a className={css.session} data-ampi-session={row.session} data-need={row.source}
							onPointerDown={(event) => { if (event.button === 0) prepareCoding(preHold, row.session, row.main as ConversationKey | undefined); }}
							data-arc-interpretation={row.source === "arc" ? "" : undefined}
							title={`${row.title}\n${row.place} · ${row.why}${row.source === "arc" ? "\nA model's reading of the Session's Arc, not a request." : ""}`}
							href={links.href({ kind: "workspace", workspace: row.session }, coding)}
							onClick={(event) => {
								if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
								event.preventDefault();
								links.open({ kind: "workspace", workspace: row.session }, coding);
							}}>
							<span className={css.mark} data-activity={row.status}><SessionMark status={row.status} reason={row.reason} /></span>
							<span className={css.title}><bdi>{row.title}</bdi><span> · {row.place} · {row.why}</span></span>
							{row.requests.length > 0 && id !== "needs" && <small className={css.badge} data-badge="request">{plural(row.requests.length, "request")}</small>}
							{row.status === "unread" && id !== "quiet" && <small className={css.badge} data-badge="unread">New answer</small>}
							{row.workers > 0 && <small className={css.badge} data-badge="workers">{plural(row.workers, "subagent")}</small>}
							<TimeAgo at={row.touchedAt} title={new Date(row.touchedAt).toLocaleString()} />
						</a>
						{row.report && (
							// Coding at the session with the Reports pane on this report (side/Reports.tsx), as the row opens.
							<a className={css.report} data-ampi-report={row.report.thing}
								title={row.report.name || (row.report.kind === "document" ? "Markdown document" : "HTML widget")}
								href={links.href({ kind: "workspace", workspace: row.session }, { ...coding, piece: reportsPiece(row.report.thing) })}
								onClick={(event) => {
									if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
									event.preventDefault();
									links.open({ kind: "workspace", workspace: row.session }, { ...coding, piece: reportsPiece(row.report!.thing) });
								}}>
								Report <span aria-hidden="true">↗</span>
							</a>
						)}
						</div>
					))}
				</div>
			)}
			{rows.length > PAGE && (
				<div className={css.pager} data-ampi-pager={id}>
					<button type="button" disabled={start === 0} onClick={() => turn(Math.max(0, start / PAGE - 1))}>Previous</button>
					<small>{start + 1}–{Math.min(start + PAGE, rows.length)} of {rows.length.toLocaleString()}</small>
					<button type="button" disabled={start + PAGE >= rows.length} onClick={() => turn(start / PAGE + 1)}>Next</button>
				</div>
			)}
			{note && <p className={css.note} data-arc-coverage={id === "needs" ? "" : undefined}>{note}</p>}
		</section>
	);
}

export type OverviewProps = {
	model: ReturnType<typeof overviewOf>;
	/** Why the lists may be incomplete or old: offline, more rows not loaded, worker counts missing. */
	notes: readonly string[];
	timeline: string | undefined;
	openTimeline?: () => void;
	/** The Inbox request rows and their count, leading the Needs-you card, and its heading link to the Inbox. */
	requests?: ReactNode;
	requestCount?: number;
	inboxLink?: ReactNode;
	/** What the Arc count did not check (the original's coverage line). */
	arcNote?: string | undefined;
	/** The project and find field, between the summary and the cards. */
	filters?: ReactNode;
	/** A place with no session at all, and the address that starts one. */
	fresh: WorkspaceId | undefined;
	start: string | undefined;
	filtered: boolean;
};

export function Overview({
	model, notes, timeline, openTimeline, requests, requestCount, inboxLink, arcNote, filters, fresh, start, filtered,
}: OverviewProps) {
	const { rows, unread, needs, running, teams, quiet } = model;
	// The Inbox's request rows stand for their sessions on the card; a session's other signals follow below them.
	// Without request rows (a page that holds no Inbox) the sessions with requests stay as rows.
	const signals = requests === undefined ? needs : needs.filter((row) => row.source !== "request");
	const needCount = (requests === undefined ? 0 : (requestCount ?? 0)) + signals.length;
	// While the Inbox is still read, the card says so in its request rows and claims no empty state.
	const asking = requests !== undefined && requestCount === undefined;
	return (
		<div className={css.overview} data-ampi-overview="">
			<section className={css.summary} aria-label="Activity since your last visit">
				<h1>Since you last read each Session</h1>
				<p>
					<span data-ampi-unread="" title={`${plural(rows.length, "Session")} in scope: active in the last 96 hours, or working, flagged or failed now.`}>
						{plural(unread, "Session")} with answers you have not read.
					</span>{" "}
					{needCount
						? `${needCount.toLocaleString()} ${needCount === 1 ? "has" : "have"} a signal that ${needCount === 1 ? "it needs" : "they need"} you.`
						: "No Session has a positive signal that it needs you."}
				</p>
				{notes.length > 0 && <p className={css.warning} role="status">{notes.join(" ")}</p>}
				<a data-ampi-timeline-link="" href={timeline} onClick={(event) => {
					if (!openTimeline || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
					event.preventDefault();
					openTimeline();
				}}>See changes in Timeline <span aria-hidden="true">↗</span></a>
			</section>
			{filters}
			{fresh && start ? <FirstUse workspace={fresh} start={start} /> : (
				<div className={css.cards}>
					<Card id="needs" title="Needs you" rows={signals} lead={requests} count={needCount} action={inboxLink}
						empty={asking ? "" : "No Inbox request, failed run or flag. Idle Sessions are not necessarily done."} note={arcNote} />
					{!rows.length ? (
						<div className={css.empty}>
							<h2>{filtered ? "No matching sessions" : "No Session in scope"}</h2>
							{!filtered && <p>Nothing was active in the last 96 hours. Older Sessions stay in Coding.</p>}
							{!filtered && start && <a href={start}>Start a session →</a>}
						</div>
					) : (
						<>
							<Card id="running" title="Running now" rows={running} empty="No agent is working right now." />
							<Card id="teams" title="Teams" rows={teams} empty="No Session has subagents." />
							<Card id="quiet" title="Quiet, not marked finished" rows={quiet} empty="No quiet Session in scope." />
						</>
					)}
				</div>
			)}
		</div>
	);
}
