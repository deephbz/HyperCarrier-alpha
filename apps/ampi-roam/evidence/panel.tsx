// Host controls placement and navigation. Without a controlled view the reader can switch lenses in place.
import { MessageMarkdown } from "./MessageMarkdown.tsx";
import { PageConnection, useRegistry } from "@earendil-works/pi-roam/v1/web";
import { memo, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { type EvidenceRow, type EvidenceSource, type EvidenceTarget, type EvidenceView } from "./projection.ts";
import { Hud } from "../compact/Hud.tsx";
import { Find } from "./Find.tsx";
import { useEvidence } from "./reader.ts";
import { ChapterPanel } from "../chapters/ChapterPanel.tsx";
import { SessionUsage } from "../overview/Spend.tsx";
import { accounting, ownerInput as owner, question, quote, rarebit, requestLine } from "./assessment.ts";
import { QuoteEditor } from "./quote.tsx";
import styles from "./panel.module.css";

export type EvidencePanelProps = EvidenceTarget & {
	view?: EvidenceView;
	onSource?: (source: EvidenceSource) => void;
	/** The source's address: with it a source is an anchor (new tab, copy link) whose plain press calls `onSource`. */
	sourceHref?: (source: EvidenceSource) => string;
};
const views = { rarebit: "Rarebit", usage: "Usage", arc: "Arc" } as const;

export function EvidencePanel({ session, conversation, view, onSource }: EvidencePanelProps) {
	const [chosen, choose] = useState<EvidenceView>("rarebit");
	const mode = view ?? chosen;
	// Keep the live conversation and historical cursor across views. Only Rarebit owns message controls.
	const feed = useEvidence({ session, conversation });
	if (feed.kind === "loading") return <p role="status">Loading conversation…</p>;
	if (feed.kind !== "ready") return <p role="status">{feed.reason || "Conversation unavailable."}</p>;
	const tabs = view ? null : (
		<div className={styles.tabs} role="group" aria-label="Evidence view">
			{(Object.keys(views) as EvidenceView[]).map((key) => (
				<button type="button" key={key} aria-pressed={mode === key} onClick={() => choose(key)}>
					{views[key]}
				</button>
			))}
		</div>
	);
	return (
		<section className={styles.panel} aria-label={`Conversation ${conversation} evidence`}>
			{tabs && <div className={styles.bar}>{tabs}</div>}
			{mode === "rarebit" ? (
				<Rarebit
					key={`${session}:${conversation}`}
					session={session}
					conversation={conversation}
					feed={feed}
					onSource={onSource}
				/>
			) : mode === "usage" ? (
				<SessionUsage session={session} />
			) : (
				<ChapterPanel
					key={`${session}:${conversation}`}
					session={session}
					conversation={conversation}
					latestEntry={feed.latestEntry}
				/>
			)}
		</section>
	);
}

/** Rarebit alone, for a host that places Usage and Arc itself (the session's side pane). */
export function RarebitReader({
	session,
	conversation,
	onSource,
	sourceHref,
	reading,
}: Omit<EvidencePanelProps, "view"> & {
	/** What the ⋯ menu offers first: the host's conversation choice (Reading). */
	reading?: ReactNode;
}) {
	const feed = useEvidence({ session, conversation });
	if (feed.kind === "loading") return <p role="status">Loading conversation…</p>;
	if (feed.kind !== "ready") return <p role="status">{feed.reason || "Conversation unavailable."}</p>;
	return (
		<section className={styles.panel} aria-label={`Conversation ${conversation} Rarebit`}>
			<Rarebit
				key={`${session}:${conversation}`}
				session={session}
				conversation={conversation}
				feed={feed}
				onSource={onSource}
				sourceHref={sourceHref}
				reading={reading}
			/>
		</section>
	);
}

// The original panel's marks and times (apps/ampi web/src/views/rarebit/View.tsx:15-27).
type Kind = "user" | "continuation" | "stop" | "error" | "compaction";
const MARK: Record<Kind, string> = {
	user: "□ You",
	continuation: "• Agent continues",
	stop: "● Agent stops",
	error: "× Terminal error",
	compaction: "Compacted",
};
const GLYPH: Record<Kind, string> = { user: "□", continuation: "•", stop: "●", error: "×", compaction: "" };
function kindOf(row: EvidenceRow): Kind {
	if (row.kind === "pi.compaction") return "compaction";
	if (row.role === "user") return "user";
	if (row.outcome === "toolUse") return "continuation";
	if (row.outcome === "stop") return "stop";
	return "error";
}
const clock = (at: number) =>
	new Date(at).toLocaleTimeString([], { hour12: false, hour: "2-digit", minute: "2-digit" });
function messageTime(time: number | undefined) {
	if (time === undefined || !Number.isFinite(new Date(time).getTime())) return "—";
	const date = new Date(time);
	const today = date.toDateString() === new Date().toDateString();
	return `${today ? "" : `${date.toLocaleDateString(undefined, { month: "short", day: "numeric" })} · `}${clock(time)}`;
}
/** The mark's words: the original's, with a person's or a question's provenance where Roam knows it. */
function markLabel(row: EvidenceRow, kind: Kind) {
	const wording = requestLine(row)
		? " · direct request wording"
		: question(row)
			? row.author === "person"
				? " · human question"
				: " · agent question"
			: "";
	if (kind === "user") return `${row.author === "person" ? MARK.user : `□ ${row.label}`}${wording}`;
	if (kind === "error") return row.outcome === "length" ? "× Reply cut off at the length limit" : MARK.error;
	return MARK[kind] + wording;
}

function Icon({ name }: { name: "copy" | "quote" | "transcript" | "find" }) {
	// The original's 24 px monochrome glyphs (View.tsx:17-20); quote and find drawn in the same stroke.
	const paths = {
		copy: "M8 8h11v12H8z M5 16H3V3h11v2",
		transcript: "M4 4h16v13H9l-5 4z M8 8h8 M8 12h6",
		quote: "M5 7h5v5H7l-1 4 M14 7h5v5h-3l-1 4",
		find: "M10.5 4a6.5 6.5 0 1 0 0 13a6.5 6.5 0 1 0 0-13z M15.5 15.5L20 20",
	};
	return (
		<svg
			width="14"
			height="14"
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			strokeWidth="1.6"
			aria-hidden="true"
		>
			<path d={paths[name]} />
		</svg>
	);
}

/** The element that scrolls the pane: the nearest scrolling ancestor (the side area's view), else the page. */
function scrollerOf(node: Element | null): HTMLElement {
	let at = node?.parentElement ?? null;
	while (at && !/auto|scroll/.test(getComputedStyle(at).overflowY)) at = at.parentElement;
	return at ?? (document.scrollingElement as HTMLElement) ?? document.documentElement;
}
/** The windows of `SEEK_WINDOW` entries Prev or Next reads a press before it stops and says so. */
const SEEKS = 10;

type RarebitProps = EvidenceTarget & {
	feed: Extract<ReturnType<typeof useEvidence>, { kind: "ready" }>;
	onSource: EvidencePanelProps["onSource"];
	sourceHref?: EvidencePanelProps["sourceHref"];
	reading?: ReactNode;
};
function Rarebit({ session, conversation, feed, onSource, sourceHref, reading }: RarebitProps) {
	const panel = useRef<HTMLDivElement>(null);
	const toolbar = useRef<HTMLDivElement>(null);
	const list = useRef<HTMLDivElement>(null);
	// Coding scrolls the whole pane. A scrollTop write ignores scroll-margin, so measure the
	// sticky toolbar and use the same inset below it as the first message at the top.
	function readingLine() {
		const inset = list.current ? parseFloat(getComputedStyle(list.current).paddingBlockStart) : 0;
		return (toolbar.current?.getBoundingClientRect().height ?? 0) + (inset || 0);
	}
	const [finding, find] = useState(false);
	const [continuations, showContinuations] = useState(true);

	const connection = useRegistry(PageConnection);
	const offline = connection !== undefined && connection !== "connected";

	// Activity keeps component state while hidden. Drop the search and its worker hold instead.
	useLayoutEffect(() => {
		if (!finding) return;
		const close = () => find(false);
		if (offline) close();
		const visibility = () => {
			if (document.hidden) close();
		};
		document.addEventListener("visibilitychange", visibility);
		window.addEventListener("pagehide", close);
		return () => {
			document.removeEventListener("visibilitychange", visibility);
			window.removeEventListener("pagehide", close);
			close();
		};
	}, [finding, offline, feed.grant]);
	const selected = feed.rows.filter(rarebit);
	const operational = (row: EvidenceRow) =>
		row.kind === "pi.compaction" || row.outcome === "error" || row.outcome === "length";
	// Chronological, as the transcript beside it and the original: the newest at the end.
	const shown = feed.rows.filter(
		(row) => (rarebit(row) && (continuations || row.outcome !== "toolUse")) || operational(row),
	);
	const first = feed.rows[0]?.source.entry;
	const last = feed.rows.at(-1)?.source.entry;
	const busy = offline || feed.pending;
	const counts = {
		user: selected.filter(owner).length,
		interim: selected.filter((row) => row.outcome === "toolUse").length,
		stop: selected.filter((row) => row.outcome === "stop").length,
	};

	// The reading place. The pane opens pinned to the newest end and follows new messages while pinned; a reader who
	// scrolls up keeps their place. A page move or Hide/Show places a message (`place`); the layout effect writes it.
	const pinned = useRef(true);
	// As in the original Rarebit View, add only the missing distance after the last message. Without
	// it the browser clamps a short conversation at the bottom and every Next hits the same row.
	const space = useRef<HTMLDivElement>(null);
	function clearSpace() {
		if (space.current) space.current.style.height = "";
	}
	function align(node: HTMLElement, offset = readingLine()) {
		const scroller = scrollerOf(panel.current);
		const top = node.getBoundingClientRect().top;
		const target = scroller.scrollTop + top - scroller.getBoundingClientRect().top - offset;
		if (space.current && panel.current) {
			const existing = parseFloat(space.current.style.height) || 0;
			const below = panel.current.getBoundingClientRect().bottom - existing - top;
			const needed = Math.ceil(scroller.clientHeight - below - offset);
			space.current.style.height = needed > 0 ? `${needed}px` : "";
		}
		pinned.current = false;
		scroller.scrollTop = target;
	}
	const place = useRef<{ entry?: number; at: "top" | "bottom" | "line" | "lastOwner" | "firstOwner"; offset?: number }>(
		undefined,
	);
	useEffect(() => {
		const scroller = scrollerOf(panel.current);
		const target = scroller === document.scrollingElement ? window : scroller;
		const scrolled = () => {
			pinned.current = !space.current?.style.height && scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 24;
		};
		target.addEventListener("scroll", scrolled, { passive: true });
		// Markdown and pictures settle after the first paint: while pinned, the newest end stays in view as they grow.
		const grown = new ResizeObserver(() => {
			if (pinned.current) scroller.scrollTop = scroller.scrollHeight;
		});
		if (panel.current) grown.observe(panel.current);
		return () => {
			target.removeEventListener("scroll", scrolled);
			grown.disconnect();
		};
	}, []);
	const shownKey = `${shown[0]?.source.entry}:${shown.at(-1)?.source.entry}:${shown.length}`;
	useLayoutEffect(() => {
		const scroller = scrollerOf(panel.current);
		const want = place.current;
		place.current = undefined;
		if (want) {
			const owners = [...(panel.current?.querySelectorAll<HTMLElement>("[data-ampi-owner]") ?? [])];
			const node =
				want.at === "lastOwner"
					? owners.at(-1)
					: want.at === "firstOwner"
						? owners[0]
						: want.entry === undefined
							? undefined
							: panel.current?.querySelector<HTMLElement>(`[data-ampi-entry="${want.entry}"]`);
			if (node) {
				align(node, want.offset);
				return;
			}
			clearSpace();
			if (want.at === "top" || want.at === "firstOwner") {
				scroller.scrollTop = 0;
				pinned.current = false;
				return;
			}
		}
		if (want?.at === "bottom" || want?.at === "lastOwner" || (pinned.current && !feed.historical)) {
			scroller.scrollTop = scroller.scrollHeight;
			pinned.current = !feed.historical;
		}
	}, [shownKey, feed.historical]);

	/** The owner messages' rows and their offsets from the reading line. */
	function owners() {
		const scroller = scrollerOf(panel.current);
		const line = scroller.getBoundingClientRect().top + readingLine();
		return [...(panel.current?.querySelectorAll<HTMLElement>("[data-ampi-owner]") ?? [])].map((node) => ({
			node,
			top: node.getBoundingClientRect().top - line,
		}));
	}
	// Prev/Next align the previous or next owner message with the reading line. Past the loaded page they seek: up to
	// SEEKS windows a press, the reading place kept until one is found; a stopped seek says so and continues from where
	// it stopped. (The original stepped within its loaded page only: View.tsx:66-67.)
	const [seeking, setSeeking] = useState<"older" | "newer">();
	const [seekNote, setSeekNote] = useState<{
		text: string;
		resume?: { direction: string; from: number; at: string };
	}>();
	async function step(direction: "older" | "newer") {
		const rows = owners();
		// At the newest end all starts may fit below the reading line. In that case the last owner
		// is current, so Prev goes to its predecessor. Once aligned, use the reading line as usual.
		const fits = pinned.current && rows.length > 1 && rows[0]!.top > 2;
		const hit = direction === "older"
			? fits ? rows.at(-2) : rows.findLast((row) => row.top < -2)
			: rows.find((row) => row.top > 2);
		setSeekNote(undefined);
		if (hit) {
			align(hit.node);
			return;
		}
		const which = direction === "older" ? "previous" : "next";
		if (!(direction === "older" ? feed.canOlder : feed.canNewer)) {
			setSeekNote({ text: `No ${which} owner message in this conversation.` });
			return;
		}
		const resume = seekNote?.resume;
		const from = resume?.direction === direction && resume.at === shownKey ? resume.from : undefined;
		setSeeking(direction);
		const result = await feed.seek(direction, { from, windows: SEEKS });
		setSeeking(undefined);
		if (result.kind === "found") {
			place.current = { at: "line", entry: result.entry };
			// The page may not change (newer, in the live rows): place it now as well.
			requestAnimationFrame(() => {
				const node = panel.current?.querySelector<HTMLElement>(`[data-ampi-entry="${result.entry}"]`);
				if (!node || place.current === undefined) return;
				place.current = undefined;
				align(node);
			});
		} else if (result.kind === "stopped")
			setSeekNote({
				text: `No ${which} owner message in the ${result.scanned.toLocaleString()} entries checked (through #${result.from}). Press ${direction === "older" ? "Prev" : "Next"} to keep looking.`,
				resume: { direction, from: result.from, at: shownKey },
			});
		else if (result.kind === "failed") setSeekNote({ text: "Could not read further. Try again." });
		else setSeekNote({ text: `No ${which} owner message in this conversation.` });
	}
	function page(direction: "older" | "newer") {
		// Older: the newest of the earlier page sits at its end, where the reader came from. Newer: its start.
		place.current = { at: direction === "older" ? "bottom" : "top" };
		void feed.move(direction);
	}
	function latest() {
		place.current = { at: "bottom" };
		pinned.current = true;
		feed.latest();
	}
	function toggleHide() {
		// Keep the reading place: the first row at or below the reading line stays where it is.
		const scroller = scrollerOf(panel.current);
		const line = scroller.getBoundingClientRect().top + readingLine();
		const anchor = [...(panel.current?.querySelectorAll<HTMLElement>("[data-ampi-entry]") ?? [])].find(
			(node) => node.getBoundingClientRect().bottom > line && (!continuations || node.dataset.kind !== "continuation"),
		);
		if (anchor && !pinned.current)
			place.current = {
				at: "line",
				entry: Number(anchor.dataset.ampiEntry),
				offset: anchor.getBoundingClientRect().top - scroller.getBoundingClientRect().top,
			};
		showContinuations(!continuations);
	}
	const item = (row: EvidenceRow) => (
		<SourceRow key={row.source.entry} row={row} onSource={onSource} sourceHref={sourceHref} />
	);
	return (
		<div ref={panel} className={styles.reader}>
			<div ref={toolbar} className={styles.toolbar} role="toolbar" aria-label="Rarebit">
				<span
					className={styles.counts}
					data-ampi-counts=""
					title={`Loaded page: ${counts.user} owner messages, ${counts.interim} interim replies, ${counts.stop} final replies.${continuations ? "" : ` ${counts.interim} interim replies hidden.`}`}
				>
					<span aria-label={`${counts.user} owner messages`}>□{counts.user}</span>{" "}
					<span aria-label={`${counts.interim} interim replies`}>•{counts.interim}</span>{" "}
					<span aria-label={`${counts.stop} final replies`}>●{counts.stop}</span>
				</span>
				<button
					type="button"
					className={styles.ghost}
					aria-pressed={!continuations}
					aria-label={`${continuations ? "Hide" : "Show"} ${counts.interim} interim replies`}
					title={`${continuations ? "Hide" : "Show"} interim replies`}
					disabled={!counts.interim}
					onClick={toggleHide}
				>
					{continuations ? "Hide" : "Show"} •
				</button>
				<button
					type="button"
					className={`${styles.ghost} ${styles.icon}`}
					aria-label="Find"
					aria-expanded={finding}
					disabled={offline}
					title="Find across this conversation"
					onClick={() => find(!finding)}
				>
					<Icon name="find" />
				</button>
				<details className={styles.menu}>
					<summary className={`${styles.ghost} ${styles.icon}`} aria-label="More" title="Reading, details and context">
						⋯
					</summary>
					<div className={styles.menuPanel}>
						{reading}
						<section aria-label="Details" data-ampi-details="">
							<strong>Details</strong>
							<small>
								{offline ? "Offline · last received" : feed.historical ? "History" : "Latest commits"} · {shown.length}{" "}
								of {feed.rows.length} entries
								{first && (
									<>
										{" "}
										· #{first}–{last}
										{feed.canOlder && " · earlier entries omitted"}
										{feed.canNewer && ` · newer through #${feed.latestEntry}`}
									</>
								)}
							</small>
							<small>
								Conversation {conversation} · page totals · <Stats stats={accounting(feed.rows)} />
							</small>
							<small>
								{selected.length} prose entries · ~
								{Math.ceil(selected.reduce((sum, row) => sum + row.prose.length, 0) / 4).toLocaleString()} prose tokens
								(characters ÷ 4). Relays are omitted. Compactions and errors are markers only.
							</small>
							{shown.some((row) => !!row.prose.trim()) && <CopyVisible rows={shown} />}
						</section>
						<section aria-label="Context" data-ampi-context="">
							<strong>Context</strong>
							<Hud key={`hud:${session}:${conversation}`} session={session} conversation={conversation} />
						</section>
					</div>
				</details>
			</div>
			{finding && !offline && (
				<Find
					key={`${session}:${conversation}`}
					session={session}
					conversation={conversation}
					latest={feed.latestEntry}
					onSource={onSource}
				/>
			)}
			{offline && (
				<p className={styles.state} role="status">
					Offline · last received
				</p>
			)}
			{feed.pending && !seeking && (
				<p className={styles.state} role="status">
					Loading page…
				</p>
			)}
			{feed.failed && (
				<p className={styles.state} role="alert">
					Could not load that page. Try again.
				</p>
			)}
			<div ref={list} className={styles.list}>
				{feed.canOlder && (
					<button type="button" className={styles.earlier} disabled={busy} onClick={() => page("older")}>
						Older
					</button>
				)}
				{!shown.length ? (
					<p className={styles.state}>
						{feed.rows.length
							? "No selected prose on this page."
							: "No messages yet. Human messages and agent prose appear here; tool traffic stays in the transcript."}
					</p>
				) : (
					shown.map(item)
				)}
				{feed.canNewer && (
					<button type="button" className={styles.earlier} disabled={busy} onClick={() => page("newer")}>
						Newer
					</button>
				)}
			</div>
			<div ref={space} data-ampi-step-space="" aria-hidden="true" />
			<footer className={styles.footer}>
				{(seeking || seekNote) && (
					<span className={styles.seek} role="status" data-ampi-seek={seeking ?? "note"}>
						{seeking ? `Looking for the ${seeking === "older" ? "previous" : "next"} owner message…` : seekNote?.text}
					</span>
				)}
				{feed.historical && (
					<button type="button" className={styles.ghost} onClick={latest}>
						Latest
					</button>
				)}
				<button
					type="button"
					className={styles.ghost}
					onClick={() => {
						clearSpace();
						scrollerOf(panel.current).scrollTop = 0;
						pinned.current = false;
					}}
				>
					↑ Top
				</button>
				<button
					type="button"
					className={styles.ghost}
					aria-label="Previous owner message"
					title="Previous owner message"
					disabled={busy || (!counts.user && !feed.canOlder)}
					onClick={() => void step("older")}
				>
					Prev
				</button>
				<button
					type="button"
					className={styles.ghost}
					aria-label="Next owner message"
					title="Next owner message"
					disabled={busy || (!counts.user && !feed.canNewer)}
					onClick={() => void step("newer")}
				>
					Next
				</button>
				<button
					type="button"
					className={styles.ghost}
					onClick={() => {
						clearSpace();
						const scroller = scrollerOf(panel.current);
						scroller.scrollTop = scroller.scrollHeight;
						pinned.current = !feed.historical;
					}}
				>
					↓ Bottom
				</button>
			</footer>
		</div>
	);
}

/** The source of every shown message, in order, each with its citation: the page as the original's Copy copied it. */
function CopyVisible({ rows }: { rows: readonly EvidenceRow[] }) {
	const [notice, notify] = useState("");
	useEffect(() => {
		if (!notice) return;
		const timer = setTimeout(() => notify(""), 4000);
		return () => clearTimeout(timer);
	}, [notice]);
	async function copy() {
		const clips = rows.flatMap((row) => {
			const citation = row.prose.trim() ? quote(row, row.prose) : undefined;
			return citation ? [`${markLabel(row, kindOf(row))} ${messageTime(row.time)}\n${citation}`] : [];
		});
		if (!clips.length) {
			notify("No visible prose to copy.");
			return;
		}
		try {
			await navigator.clipboard.writeText(clips.join("\n\n"));
			notify(`Copied ${clips.length} ${clips.length === 1 ? "passage" : "passages"} with sources.`);
		} catch {
			notify("Clipboard unavailable. Select text and copy manually.");
		}
	}
	return (
		<>
			<button type="button" className={styles.ghost} onClick={() => void copy()}>
				Copy visible prose
			</button>
			{notice && <span role="status">{notice}</span>}
		</>
	);
}

function Stats({ stats }: { stats: ReturnType<typeof accounting> }) {
	const { start, end, tokens, missing } = stats;
	return (
		<>
			{start ? new Date(start).toLocaleString() : "Time unavailable"}
			{end && end !== start && ` – ${new Date(end).toLocaleString()}`}
			{tokens !== undefined && ` · ${tokens.toLocaleString()} reported tokens incl. cache`}
			{missing > 0 && ` · usage missing for ${missing} response${missing === 1 ? "" : "s"}`}
		</>
	);
}

/**
 * Whether Coding's transcript can reveal the row's entry at `~c/<key>/~entry/<n>`. Its reveal finds only rows that
 * name a message (pi-roam plugins/transcript/rows.ts `messageEntry`: a user row for an input, user or chat entry, an
 * answer row for an assistant entry with text, an entry row for another plugin's entry). A compaction or reset is a
 * marker, a system entry and a tool result have no row of their own, and an assistant entry without text is a step or
 * a failure row: none of them is addressable. Here that is exactly a row with prose (`role`), which `project` gives
 * only to an input with an author or a `pi.user` entry, and an assistant `stop` or `toolUse` with text.
 */
export function addressable(row: EvidenceRow) {
	return row.role !== undefined;
}

type SourceProps = {
	row: EvidenceRow;
	onSource: EvidencePanelProps["onSource"];
	sourceHref?: EvidencePanelProps["sourceHref"];
};
/** The open-entry icon: a link to the entry in Coding's transcript, or nothing where Coding cannot show it. */
function Source({ row, onSource, sourceHref }: SourceProps) {
	const { source } = row;
	if (!addressable(row)) return null;
	const ref = `${String(source.origin) === source.conversation ? "" : `${source.origin}/`}#${source.entry}`;
	const title = `Transcript · conversation ${source.origin} · entry ${source.entry}`;
	if (sourceHref)
		return (
			<a
				className={styles.icon}
				data-ampi-cite={source.entry}
				data-pi-roam-reactivate=""
				href={sourceHref(source)}
				title={title}
				aria-label={`Source ${ref}`}
				onClick={(e) => {
					// A modified press keeps the browser's own move (new tab, copy link).
					if (!onSource || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
					e.preventDefault();
					onSource(source);
				}}
			>
				<Icon name="transcript" />
			</a>
		);
	if (onSource)
		return (
			<button
				type="button"
				className={`${styles.ghost} ${styles.icon}`}
				title={title}
				aria-label={`Source ${ref}`}
				onClick={() => onSource(source)}
			>
				<Icon name="transcript" />
			</button>
		);
	return null;
}

/**
 * The text of `range` inside `body` as drawn: the words in place, blocks apart by line breaks, no markup copied (as the
 * transcript quote reads a selection, annotation/transcript.ts `prose`).
 */
function drawnText(body: HTMLElement, range: Range) {
	let text = "";
	let gap = 0;
	const visit = (node: Node) => {
		if (!range.intersectsNode(node)) return;
		if (node instanceof Text) {
			const part = node.data.slice(
				node === range.startContainer ? range.startOffset : 0,
				node === range.endContainer ? range.endOffset : undefined,
			);
			if (!part) return;
			if (text && gap) text += "\n".repeat(gap);
			text += part;
			gap = 0;
			return;
		}
		if (!(node instanceof HTMLElement) || node.matches("script,style,button")) return;
		if (node.tagName === "BR") {
			text += "\n";
			return;
		}
		const block = node.tagName === "P" ? 2 : node.matches("div,pre,li,blockquote,h1,h2,h3,h4,h5,h6,tr") ? 1 : 0;
		gap = Math.max(gap, block);
		node.childNodes.forEach(visit);
		gap = Math.max(gap, block);
	};
	visit(body);
	return text.replace(/^(?:[ \t]*\n)+|\s+$/g, "");
}

const SourceRow = memo(function SourceRow({ row, onSource, sourceHref }: SourceProps) {
	const { prose } = row;
	const kind = kindOf(row);
	const label = markLabel(row, kind);
	const content = useRef<HTMLDivElement>(null);
	const [selection, setSelection] = useState<string>();
	const [rendered, setRendered] = useState<string>();
	const tapped = useRef("");
	const [copied, setCopied] = useState<"Copied" | "Copy failed">();
	useEffect(() => {
		if (!copied) return;
		const timer = setTimeout(() => setCopied(undefined), 1500);
		return () => clearTimeout(timer);
	}, [copied]);
	// The message's source words with their citation, as the original's Copy (never the rendered text alone).
	async function copy() {
		const citation = quote(row, prose);
		try {
			if (!citation) throw new Error("no prose");
			await navigator.clipboard.writeText(citation);
			setCopied("Copied");
		} catch {
			setCopied("Copy failed");
		}
	}
	// The selection's words: its literal source where it matches exactly, else what the reader sees (drawn Markdown).
	function selectedText() {
		const picked = window.getSelection();
		const body = content.current;
		if (!body || picked?.rangeCount !== 1) return "";
		const range = picked.getRangeAt(0);
		if (range.collapsed || !body.contains(range.commonAncestorContainer)) return "";
		const literal = range.toString();
		if (quote(row, literal)) return literal;
		const seen = drawnText(body, range);
		return quote(row, seen, drawn()) ? seen : "";
	}
	/** The entry's whole drawn text, the citation's check for a rendered selection. */
	function drawn() {
		const body = content.current;
		if (!body) return undefined;
		const all = document.createRange();
		all.selectNodeContents(body);
		return drawnText(body, all);
	}
	function annotate() {
		// The drawn text is read once, as the editor opens: the citation checks a rendered selection against it.
		setRendered(selection === undefined ? drawn() : undefined);
		setSelection(selection === undefined ? selectedText() || tapped.current : undefined);
		tapped.current = "";
	}
	const time = (
		<time
			dateTime={row.time === undefined ? undefined : new Date(row.time).toISOString()}
			title={row.time === undefined ? "Time unavailable" : new Date(row.time).toLocaleString()}
		>
			{messageTime(row.time)}
		</time>
	);
	if (kind === "compaction")
		return (
			<article
				className={styles.compaction}
				data-kind="compaction"
				data-ampi-entry={row.source.entry}
				title={`Entry #${row.source.entry} · Coding's transcript shows it as a divider, not a message`}
			>
				── Context compacted {messageTime(row.time)} · context restarts here ──
			</article>
		);
	return (
		<article
			className={styles.row}
			data-phase={row.outcome}
			data-kind={kind}
			data-ampi-entry={row.source.entry}
			data-ampi-owner={owner(row) ? "" : undefined}
		>
			<header className={styles.byline}>
				<span className={styles.mark} aria-label={label} title={label}>
					{GLYPH[kind]}
				</span>
				{time}
				<span className={styles.actions}>
					{prose && (
						<button
							type="button"
							className={`${styles.ghost} ${styles.icon}`}
							aria-label="Copy message"
							title={copied ?? "Copy the message with its source"}
							onClick={() => void copy()}
						>
							{copied === "Copied" ? "✓" : copied ? "!" : <Icon name="copy" />}
						</button>
					)}
					{copied && (
						<span className={styles.hidden} role="status">
							{copied}
						</span>
					)}
					{prose && (
						<button
							type="button"
							className={`${styles.ghost} ${styles.icon}`}
							data-ampi-row-quote=""
							aria-label="Quote & comment"
							title="Quote selected words and add a comment"
							aria-expanded={selection !== undefined}
							onPointerDown={() => {
								tapped.current = selectedText();
							}}
							onPointerCancel={() => {
								tapped.current = "";
							}}
							onMouseDown={(e) => e.preventDefault()}
							onClick={annotate}
						>
							<Icon name="quote" />
						</button>
					)}
					<Source row={row} onSource={onSource} sourceHref={sourceHref} />
				</span>
			</header>
			{prose ? (
				<div className={styles.prose} data-ampi-prose={row.source.entry} ref={content}>
					<MessageMarkdown text={prose} scrollerOf={scrollerOf} />
				</div>
			) : (
				<p className={styles.state}>{kind === "error" ? label.replace(/^× /, "") : row.label}</p>
			)}
			{selection !== undefined && (
				<QuoteEditor row={row} initial={selection} rendered={rendered} close={() => setSelection(undefined)} />
			)}
		</article>
	);
});
