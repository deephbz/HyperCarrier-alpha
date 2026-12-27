// One live, access-filtered list per selected session. Only an explicit review opens a document hold.
import { idOf, type SessionId, type ThingListRow } from "@earendil-works/pi-roam/v1";
import { BoardKind, BoardView } from "@earendil-works/pi-roam/v1/canvas";
import { WidgetKind, WidgetView } from "@earendil-works/pi-roam/v1/html-widgets";
import { type DocumentId, DocumentKind, DocumentView } from "@earendil-works/pi-roam/v1/markdown-documents";

import { type Access, useAction, useLinks, useThing, useThings } from "@earendil-works/pi-roam/v1/web";
import { useEffect, useState } from "react";
import css from "./artifacts.module.css";
import { Comment, type DraftSink } from "./Comment.tsx";
import { capture, type Snapshot } from "./feedback.ts";
import { Report } from "./Report.tsx";

type Selection = { session: string; conversation: string };
type Review = { session: SessionId; conversation: string; document: DocumentId };
const empty = [] as const;
const formats = [
	{ kind: DocumentKind.name, label: "Markdown", view: DocumentView },
	{ kind: WidgetKind.name, label: "HTML widget", view: WidgetView },
	{ kind: BoardKind.name, label: "Canvas", view: BoardView },
];

export function Artifacts({ session, conversation }: Selection) {
	const workspace = session as SessionId;
	const list = useThings(workspace, { from: "here" });
	if (list.kind !== "ready")
		return <output>{list.kind === "loading" ? "Finding artifacts…" : "Artifacts unavailable."}</output>;
	const rows = list.rows.filter(
		(row) => row.available && !row.blocked && row.letIn && !row.hidden && formats.some((f) => f.kind === row.kind),
	);

	return <Library key={JSON.stringify([session, conversation])} session={workspace} conversation={conversation} rows={rows} />;
}

function Library({ session, conversation, rows }: Omit<Review, "document"> & { rows: ThingListRow[] }) {
	const [open, toggle] = useState(false);
	const [query, search] = useState("");
	const compact = rows.length > 3;
	const term = compact ? query.trim().toLowerCase() : "";
	const matches = (row: ThingListRow) => !term || `${row.name} ${formats.find(f => f.kind === row.kind)?.label}`.toLowerCase().includes(term);
	return (
		<section className={css.artifacts} aria-label="Session artifacts">
			<Report session={session} conversation={conversation} count={rows.length} />
			{compact && <button type="button" className={css.browse} aria-expanded={open}
				onClick={() => { toggle(!open); search(""); }}>
				{open ? "Hide artifacts" : "Browse artifacts"}
			</button>}
			{compact && open && <input className={css.search} type="search" aria-label="Find artifact"
				placeholder="Find by name or format" value={query} onChange={e => search(e.currentTarget.value)} />}
			{/* Filtering or collapsing must not discard a review draft. Permission loss removes the row entirely. */}
			<div hidden={compact && !open} className={compact ? css.results : undefined}>
				{term && !rows.some(matches) && <p role="status">No matching artifacts.</p>}
				{rows.map(row => <div key={row.thing} hidden={!matches(row)}>
					<Artifact row={row} session={session} conversation={conversation} />
				</div>)}
			</div>
		</section>
	);
}

function Artifact({ row, session, conversation }: Omit<Review, "document"> & { row: ThingListRow }) {
	const links = useLinks();
	const [review, setReview] = useState(false);
	const format = formats.find((f) => f.kind === row.kind)!;
	const document = idOf(DocumentKind, row);
	const href = links.href(
		{ kind: "thing", workspace: session, thing: row.thing },
		{ kind: "view", view: format.view },
	);
	return (
		<div className={css.item}>
			<div className={css.row}>
				<a href={href} target="_blank" rel="noopener noreferrer">
					<span className={css.title}><bdi>{row.name || format.label}</bdi> ↗ <small>{format.label}</small></span>
				</a>
				{document && (
					<button type="button" aria-expanded={review} onClick={() => setReview(!review)}>
						{review ? "Close review" : "Quote & comment"}
					</button>
				)}
			</div>
			{review && document && <ReadSnapshot session={session} conversation={conversation} document={document} />}
		</div>
	);
}

/** A document's review: one Read hold, its Markdown captured once (a revision), then `Comment`. */
export function ReadSnapshot({ draft, ...dest }: Review & { draft?: DraftSink | undefined }) {
	const hold = useThing(DocumentKind, dest.session, dest.document, empty);
	if (hold.kind === "loading") return <output>Opening document…</output>;
	if (hold.kind !== "ready" || !hold.held.can.read) return <p role="alert">Document unavailable.</p>;
	return <ReviewSnapshot dest={dest} read={hold.held.can.read} draft={draft} />;
}

function ReviewSnapshot({ dest, read, draft }: { dest: Review; read: Access<typeof DocumentKind.contract, "read">; draft?: DraftSink | undefined }) {
	const { overlap } = useAction(read);
	const [snapshot, setSnapshot] = useState<Snapshot | null>();

	useEffect(() => {
		if (snapshot !== undefined) return;
		let active = true;
		void overlap(async (ctx) => capture((await read.readText({}, ctx)).markdown)).then((answer) => {
			if (active) setSnapshot(answer.kind === "done" ? answer.value : null);
		});
		return () => {
			active = false;
		};
	}, [read, overlap, snapshot]);
	if (snapshot === undefined) return <output>Capturing Markdown…</output>;
	if (!snapshot)
		return (
			<p role="alert">
				Could not capture this revision.{" "}
				<button
					type="button"
					onClick={() => {
						setSnapshot(undefined);
					}}
				>
					Retry
				</button>
			</p>
		);
	if (!snapshot.source.trim()) return <p>This document is empty.</p>;
	return <Comment dest={dest} snapshot={snapshot} draft={draft} />;
}
