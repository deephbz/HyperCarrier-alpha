// Explicit preview, then a follow-up to the leader or (with `draft`) an addition to the composer draft, for both
// native documents and machine file snapshots.
import type { SessionId } from "@earendil-works/pi-roam/v1";
import { AgentConversation } from "@earendil-works/pi-roam/v1/sessions";
import { PageConnection, useAction, useHeld, useRegistry } from "@earendil-works/pi-roam/v1/web";
import { useMainConversation } from "@earendil-works/pi-roam/v1/web/sessions";
import { memo, useEffect, useId, useMemo, useRef, useState } from "react";
import css from "./artifacts.module.css";
import { type Destination, type DraftAddition, delivery, draftOf, evidence, prepare, quoteLimit, type Range, type Snapshot } from "./feedback.ts";
import { type Passage, passages } from "./passages.ts";
import { appendDraftQuote } from "../annotation/draft.ts";

// Keep each selectable span a single text node. DOM offsets and string slices then agree, even for emoji.
const Reader = memo(function Reader({
	blocks,
	select,
}: {
	blocks: readonly Passage[];
	select: (range: Range | undefined) => void;
}) {
	const root = useRef<HTMLElement>(null);
	useEffect(() => {
		const reader = root.current;
		if (!reader) return;
		const doc = reader.ownerDocument;
		const changed = () => {
			const selection = doc.getSelection();
			if (!selection?.rangeCount) {
				if (doc.activeElement === reader) select(undefined);
				return;
			}
			const range = selection.getRangeAt(0);
			// Moving to the comment box must not drop the selected evidence.
			if (!range.intersectsNode(reader)) return;
			const node = range.startContainer;
			const span =
				node.nodeType === Node.TEXT_NODE
					? node.parentElement
					: node.nodeType === Node.ELEMENT_NODE
						? (node as Element)
						: null;
			const block = Number(span?.getAttribute("data-block"));
			if (
				selection.rangeCount !== 1 ||
				range.collapsed ||
				!span ||
				!reader.contains(span) ||
				!block ||
				!span.contains(range.endContainer) ||
				span.textContent !== blocks[block - 1]?.text
			) {
				select(undefined);
				return;
			}
			const start = node === span ? 0 : range.startOffset;
			const end = range.endContainer === span ? span.textContent.length : range.endOffset;
			select({ block, start, end });
		};
		doc.addEventListener("selectionchange", changed);
		return () => doc.removeEventListener("selectionchange", changed);
	}, [blocks, select]);
	return (
		<section className={css.reader} ref={root} aria-label="Captured text">
			{blocks.map(({ text, kind, context }, i) => (
				<div key={i} className={css.passage}>
					<button
						type="button"
						aria-label={`Quote block ${i + 1}`}
						onClick={() => {
							root.current?.ownerDocument.getSelection()?.removeAllRanges();
							select({ block: i + 1, start: 0, end: text.length });
						}}
					>
						“{i + 1}
					</button>
					<div>
						{kind === "cell" && context && <small>{context}</small>}
						{kind === "caption" && <small>Caption only</small>}
						<span data-kind={kind} data-block={i + 1} dir="auto">
							{text}
						</span>
					</div>
				</div>
			))}
		</section>
	);
});

const empty = [] as const;
/** Where a draft addition went: into a mounted composer, or held in page memory until one shows (side/ReportDraft.tsx). */
export type DraftOutcome = "added" | "held";
/** Where a review's feedback goes as a draft (the Reports pane), instead of a follow-up. */
export type DraftSink = (addition: DraftAddition) => DraftOutcome;
export function Comment({
	dest,
	snapshot,
	format = "markdown",
	draft,
}: {
	dest: Destination & { session: SessionId };
	snapshot: Snapshot;
	format?: "html" | "markdown";
	/**
	 * Given: the feedback goes to the composer as a draft the person sends (the Reports pane); nothing is sent from
	 * here and no send access is held. Left out: the explicit follow-up to the session leader.
	 */
	draft?: DraftSink | undefined;
}) {
	const blocks = useMemo(() => passages(snapshot.source, format), [snapshot, format]);
	const review = blocks ? { ...snapshot, blocks } : snapshot;
	const [source, switchMode] = useState(false);
	const disclosure = useId();
	const main = useMainConversation(dest.session);
	const leader = !draft && main.kind === "ready" && main.main === dest.conversation ? main.main : undefined;
	const feed = useHeld(
		AgentConversation,
		leader === undefined ? undefined : { session: dest.session, conversation: leader },
		empty,
	);
	const sender = feed.kind === "ready" ? feed.held.can.send : undefined;
	const connected = useRegistry(PageConnection);
	const action = useAction(sender);
	const [range, select] = useState<Range>();
	const [note, write] = useState("");
	const [request, pin] = useState<ReturnType<typeof prepare>>();
	const [addition, pinDraft] = useState<DraftAddition>();
	const [status, mark] = useState<"draft" | "sending" | "unknown" | "accepted">("draft");
	const [placed, place] = useState<DraftOutcome>();
	const selected = range && evidence(review, range);
	const quote = selected?.quote ?? "";
	const context = selected && "context" in selected ? selected.context : undefined;
	const identity = "document" in dest ? "document ID" : "file path and machine ID";
	const excerpt =
		quote.length > quoteLimit ? (
			<p role="alert">Select at most {quoteLimit} characters within one block or in Source.</p>
		) : (
			selected && (
				<div className={css.excerpt}>
					<small>{"block" in selected ? `Block ${selected.block} · ${selected.kind}` : "Source"}</small>
					{context && (
						<div>
							Context: <bdi>{context}</bdi>
						</div>
					)}
					<blockquote dir="auto">{quote}</blockquote>
				</div>
			)
		);
	const blocked = draft
		? undefined
		: connected !== undefined && connected !== "connected"
			? "Reconnect to send."
			: leader === undefined
				? "Cannot confirm this session's main agent."
				: feed.kind === "loading"
					? "Checking access…"
					: !sender
						? "Sending unavailable."
						: undefined;
	const send = async () => {
		if (blocked || !sender || !request || status === "sending" || status === "accepted") return;
		const input = delivery(request, dest.session, leader, "document" in dest ? dest.document : dest);
		if (!input) return;
		mark("sending");
		const result = await action.run((ctx) => sender.submit(input, ctx));
		if (result.kind !== "busy") mark(result.kind === "done" ? "accepted" : "unknown");
	};
	const pinned = draft ? addition : request;
	return (
		<div className={css.review}>
			<small title={snapshot.digest}>Snapshot · {snapshot.digest.slice(0, 12)} · Does not follow edits</small>
			{!pinned ? (
				<>
					{blocks?.length ? (
						<div className={css.mode}>
							{[false, true].map((raw) => (
								<button
									type="button"
									key={String(raw)}
									aria-pressed={source === raw}
									onClick={() => {
										if (raw !== source) {
											select(undefined);
											switchMode(raw);
										}
									}}
								>
									{raw ? "Source" : "Text"}
								</button>
							))}
						</div>
					) : (
						<small>Text view unavailable. Select directly in Source.</small>
					)}
					{!source && blocks?.length ? (
						<>
							<small>
								Text only. Images, charts and layout are missing. Tap a number to quote a block or select text within
								it.
							</small>
							<Reader blocks={blocks} select={select} />
						</>
					) : (
						<label>
							Select a passage in the {"document" in dest ? "Markdown" : "captured source"}
							<textarea
								className={css.source}
								rows={9}
								readOnly
								value={snapshot.source}
								onSelect={({ currentTarget: field }) =>
									select({ start: field.selectionStart, end: field.selectionEnd })
								}
							/>
						</label>
					)}
					{excerpt}
					<label>
						Comment
						<textarea rows={3} maxLength={4000} value={note} onChange={(event) => write(event.currentTarget.value)} />
					</label>
					<button
						type="button"
						data-ampi-primary=""
						disabled={!quote.trim() || quote.length > quoteLimit || !note.trim()}
						onClick={() => {
							if (!range) return;
							if (draft) pinDraft(draftOf(dest, review, range, note));
							else pin(prepare(dest, review, range, note));
						}}
					>
						Preview feedback
					</button>
				</>
			) : draft && addition ? (
				<>
					<p>To your draft in this conversation · {dest.conversation}</p>
					{excerpt}
					<p>{note}</p>
					<details>
						<summary>Exact draft text</summary>
						<pre data-ampi-draft-text="">{draftText(addition)}</pre>
					</details>
					{placed === "added" ? (
						<output data-ampi-draft-outcome="added">Added to the composer draft. Nothing is sent until you send it.</output>
					) : placed === "held" ? (
						<output data-ampi-draft-outcome="held">
							Held for the composer: it is added when this conversation’s composer shows. Closing the session
							view or reloading the page drops it.
						</output>
					) : (
						<>
							<p id={disclosure}>
								Adds the quote, your comment, {context && "the shown context, "}the SHA-256 digest and the {identity} to
								your draft. Nothing is sent from here: you read, edit and send it from the composer.
							</p>
							<div className={css.row}>
								<button type="button" onClick={() => pinDraft(undefined)}>
									Edit
								</button>
								<button
									type="button"
									data-ampi-primary=""
									data-ampi-add-draft=""
									aria-describedby={disclosure}
									onClick={() => place(draft(addition))}
								>
									Add to draft
								</button>
							</div>
						</>
					)}
				</>
			) : (
				request && (
					<>
						<p>To the main agent · {request.conversation}</p>
						{excerpt}
						<p>{note}</p>
						<details>
							<summary>Exact message and source</summary>
							<pre>{request.text}</pre>
						</details>
						{status === "accepted" ? (
							<output>Accepted by Roam. Check the conversation for the outcome.</output>
						) : (
							<>
								{status === "unknown" && (
									<p role="alert">Delivery unconfirmed. Retry here with the same request before closing.</p>
								)}
								<p id={disclosure}>
									Sending copies your comment, {context && "shown context, "}quote, SHA-256 digest and{" "}
									{"document" in request ? "document ID" : "file path and machine ID"} to main agent {request.conversation}.
									Session readers and the model may see them. Revoking source access won’t recall the copy.
								</p>
								<div className={css.row}>
									{status === "draft" && (
										<button type="button" onClick={() => pin(undefined)}>
											Edit
										</button>
									)}
									<button
										aria-describedby={disclosure}
										type="button"
										disabled={!!blocked || status === "sending"}
										onClick={send}
									>
										{status === "sending" ? "Sending…" : status === "unknown" ? "Retry follow-up" : "Send follow-up"}
									</button>
								</div>
							</>
						)}
					</>
				)
			)}
			{blocked && status !== "accepted" && <output>{blocked}</output>}
		</div>
	);
}

/** The text an addition puts in an empty draft (`annotation/draft.ts`): what the preview shows exactly. */
export function draftText({ quote, note }: DraftAddition): string {
	return appendDraftQuote({ text: "" }, quote, note).text;
}
