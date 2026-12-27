// Purpose: the Reports pane beside the Coding transcript: the session's native Markdown documents and HTML widgets,
// newest activity first, each opened in the existing report review (artifacts/) with revision-specific feedback that
// goes to the composer as a draft (side/ReportDraft.tsx); a file in the session folder is reviewed the same way.
// Scope: the list, the address (`~side/hc.ampi.reports[/<thing>]`), the native viewer link and the draft sink.
// Sources: the list is `BoardReports` (board/directory.ts), the native Selection behind the Overview's Report link,
// asked under this session; artifacts/Artifacts.tsx `ReadSnapshot` and artifacts/Report.tsx `ReportFile` review.
// Nothing is sent from this pane and nothing is stored beyond page memory (ReportDraft.tsx's header).
import type { Context, EpochMs, ThingId } from "@earendil-works/pi-roam/v1";
import { WidgetKind, WidgetView } from "@earendil-works/pi-roam/v1/html-widgets";
import { type DocumentId, DocumentKind, DocumentView } from "@earendil-works/pi-roam/v1/markdown-documents";
import {
	plugin,
	type RouteShape,
	useAction,
	useLinks,
	useMe,
	useSelection,
} from "@earendil-works/pi-roam/v1/web";
import { TimeAgo } from "@earendil-works/pi-roam/v1/web/sessions";
import { type SidePartProps, useSessionSide } from "@earendil-works/pi-roam/v1/web/transcript";
import { useCallback, useEffect, useMemo, useState } from "react";
import { ReadSnapshot } from "../artifacts/Artifacts.tsx";
import type { DraftSink } from "../artifacts/Comment.tsx";
import { ReportFile } from "../artifacts/Report.tsx";
import { BoardReports } from "../board/directory.ts";
import { ampiPlugin } from "../plugin.ts";
import { type DraftAddress, dismissFailed, dropHeld, offerDraft, useFailed, useHeldCount } from "./ReportDraft.tsx";
import { draftText } from "../artifacts/Comment.tsx";
import css from "./side.module.css";
import rep from "./reports.module.css";

/** A report the pane opens: a document or widget of the session, by its thing id. */
export type ReportSpot = { readonly thing: ThingId };

/** The Reports pane's token (`~side/hc.ampi.reports`); side/parts.tsx registers it. */
export const ReportsPane = plugin(ampiPlugin.name).sidePart<ReportSpot | undefined>("reports");

/** The pane's piece: none for the list, `[<thing>]` for that report opened in review. */
export const reportsRoute: RouteShape<ReportSpot | undefined> = {
	parse: (segments) => {
		const [thing, ...inner] = segments;
		if (thing === undefined) return { value: undefined, inner: [] };
		// A thing's id: any segment but an empty one (the address is a trust boundary; access decides the rest).
		if (thing === "") return undefined;
		return { value: { thing: thing as ThingId }, inner };
	},
	format: (spot) => (spot === undefined ? [] : [spot.thing]),
};

/** Coding's piece for the pane at `thing` (the Overview's Report link), or the list. */
export function reportsPiece(thing?: ThingId): readonly string[] {
	return ["~side", ReportsPane.part, ...reportsRoute.format(thing === undefined ? undefined : { thing })];
}

const formats = {
	[DocumentKind.name]: { label: "Markdown", view: DocumentView },
	[WidgetKind.name]: { label: "Widget", view: WidgetView },
} as const;
type Row = { thing: ThingId; kind: keyof typeof formats; name: string; touchedAt: EpochMs };

export function ReportsSide({ session, conversation, route }: SidePartProps<ReportSpot | undefined>) {
	const me = useMe();
	const person = me?.kind === "person" ? me.person : undefined;
	const address = useMemo<DraftAddress | undefined>(
		() => (person === undefined ? undefined : { person, session, conversation }),
		[person, session, conversation],
	);
	const waiting = useHeldCount(address);
	const failed = useFailed(address);
	// The session view closing takes this pane with it: what still waits for the composer goes too.
	useEffect(() => () => dropHeld(session), [session]);
	const draft = useCallback<DraftSink>(
		(addition) => (address ? offerDraft(address, addition) : "held"),
		[address],
	);
	const hold = useSelection(BoardReports, { workspace: session, screen: "hc.ampi.reports" });
	const rows = useMemo<Row[]>(
		() =>
			hold.kind !== "ready"
				? []
				: hold.rows.flatMap((row) =>
						row.parent === session && row.kind in formats
							? [{ thing: row.row, kind: row.kind as Row["kind"], name: row.name, touchedAt: row.touchedAt }]
							: [],
					),
		[hold, session],
	);
	const [file, pickFile] = useState(false);
	const opened = route.value?.thing;
	const missing = hold.kind === "ready" && opened !== undefined && !rows.some((row) => row.thing === opened);
	return (
		<section className={`${css.side} ${rep.reports}`} data-ampi-side="reports" aria-label="Reports">
			<div className={rep.head}>
				<h2>
					Reports{rows.length ? <small> {rows.length.toLocaleString()}</small> : null}
				</h2>
				<button type="button" data-ampi-report-file="" aria-expanded={file} onClick={() => pickFile(!file)}>
					{file ? "Close file review" : "Review a file…"}
				</button>
			</div>
			{waiting > 0 && (
				<p className={rep.note} role="status" data-ampi-draft-waiting={waiting}>
					{waiting === 1 ? "1 addition waits" : `${waiting} additions wait`} for this conversation’s composer.
				</p>
			)}
			{failed.length > 0 && address && (
				<div className={rep.failed} role="alert" data-ampi-draft-failed={failed.length}>
					<p>Could not add to the draft; copy it instead.</p>
					<textarea
						aria-label="Feedback to copy"
						readOnly
						rows={6}
						value={failed.map(draftText).join("")}
					/>
					<button type="button" onClick={() => dismissFailed(address)}>
						Dismiss
					</button>
				</div>
			)}
			{file && address && (
				<div className={rep.file} data-ampi-report-file-review="">
					<ReportFile session={session} conversation={conversation} draft={draft} />
				</div>
			)}
			{hold.kind === "loading" && <p role="status">Finding reports…</p>}
			{hold.kind !== "loading" && hold.kind !== "ready" && <p role="alert">Reports unavailable.</p>}
			{hold.kind === "ready" && !rows.length && <p role="status">This session has no reports</p>}
			{missing && (
				<p role="alert" data-ampi-report-missing="">
					That report is not in this session, or you can no longer read it.
				</p>
			)}
			{rows.length > 0 && (
				<ol className={rep.list}>
					{rows.map((row) => (
						<Item
							key={row.thing}
							row={row}
							session={session}
							conversation={conversation}
							open={row.thing === opened}
							toggle={() => route.go(row.thing === opened ? undefined : { thing: row.thing })}
							draft={address ? draft : undefined}
						/>
					))}
				</ol>
			)}
			{hold.kind === "ready" && hold.moreAfter && <More more={hold.more} />}
			<p className={rep.note}>
				Newest activity first. Feedback goes to your draft in the composer; nothing is sent from this pane.
			</p>
		</section>
	);
}

function More({ more }: { more: (context: Context) => Promise<null> }) {
	const action = useAction();
	return (
		<button type="button" className={rep.more} onClick={() => void action.run((ctx) => more(ctx))}>
			Show older reports
		</button>
	);
}

function Item({
	row,
	session,
	conversation,
	open,
	toggle,
	draft,
}: {
	row: Row;
	session: SidePartProps<undefined>["session"];
	conversation: string;
	open: boolean;
	toggle: () => void;
	draft: DraftSink | undefined;
}) {
	const links = useLinks();
	const side = useSessionSide();
	const format = formats[row.kind];
	const name = row.name || format.label;
	const href = links.href({ kind: "thing", workspace: session, thing: row.thing }, { kind: "view", view: format.view });
	const document = row.kind === DocumentKind.name;
	return (
		<li className={rep.item} data-ampi-report-row={row.thing} data-kind={row.kind} aria-current={open || undefined}>
			<div className={rep.line}>
				<small className={rep.kind}>{format.label}</small>
				<bdi className={rep.name} title={name}>
					{name}
				</bdi>
				<TimeAgo at={row.touchedAt} title={new Date(row.touchedAt).toLocaleString()} />
			</div>
			<div className={rep.actions}>
				{document && draft && (
					<button type="button" data-ampi-report-review="" aria-expanded={open} onClick={toggle}>
						{open ? "Close review" : "Quote & comment"}
					</button>
				)}
				<a
					href={href}
					data-ampi-report-viewer=""
					onClick={(event) => {
						// Inside Coding the viewer opens as a view of this session's area; else (or a modified click) the link.
						if (!side || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
						event.preventDefault();
						side.open(row.thing);
					}}
				>
					Open in viewer <span aria-hidden="true">↗</span>
				</a>
			</div>
			{open && document && draft && (
				<ReadSnapshot session={session} conversation={conversation} document={row.thing as DocumentId} draft={draft} />
			)}
			{open && !document && (
				<p className={rep.note} data-ampi-report-widget="">
					Roam shows a widget to people only as its running frame, so it can’t be quoted here. Open it in the viewer.
				</p>
			)}
		</li>
	);
}
