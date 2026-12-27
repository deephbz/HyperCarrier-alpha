// Words selected in the garden get a Note button: beside them with a mouse, along the bottom on a touch screen, where
// the system's own menu covers the place beside them. The note keeps the words and the part they stand in.
import { type RefObject, useEffect, useState } from "react";
import css from "./garden.module.css";
import { type Acts, NoteForm } from "./outline.tsx";

type Picked = { readonly part: string; readonly quote: string; readonly left: number; readonly top: number };

function picked(root: HTMLElement): Picked | undefined {
	const selection = root.ownerDocument.getSelection();
	const quote = selection?.toString().replace(/\s+/g, " ").trim() ?? "";
	if (selection === null || selection.isCollapsed || quote === "" || selection.rangeCount === 0) return undefined;
	const range = selection.getRangeAt(0);
	const node = range.commonAncestorContainer;
	const element = node instanceof Element ? node : node.parentElement;
	const part = element?.closest("[data-part]");
	if (!part || !root.contains(part) || element?.closest("textarea, input")) return undefined;
	const box = range.getBoundingClientRect();
	const over = root.getBoundingClientRect();
	return { part: part.getAttribute("data-part")!, quote: quote.slice(0, 2_000), left: Math.min(Math.max(8, box.left - over.left), over.width - 90), top: box.bottom - over.top + root.scrollTop + 6 };
}

export function SelectionNote({ root, act }: { root: RefObject<HTMLDivElement | null>; act: Acts }) {
	const [pick, setPick] = useState<Picked>();
	const [writing, setWriting] = useState<Picked>();
	useEffect(() => {
		const element = root.current;
		if (element === null) return;
		const page = element.ownerDocument;
		const changed = () => setPick(picked(element));
		page.addEventListener("selectionchange", changed);
		return () => page.removeEventListener("selectionchange", changed);
	}, [root]);
	const at = writing ?? pick;
	if (at === undefined) return null;
	return (
		<div className={css.floating} data-garden-selection="" data-writing={writing !== undefined || undefined} style={{ "--left": `${at.left}px`, "--top": `${at.top}px` } as never}>
			{writing === undefined ? (
				// Pressing must not drop the selection before it is read.
				<button className={css.floatingButton} onClick={() => { setWriting(at); root.current?.ownerDocument.getSelection()?.removeAllRanges(); }} onPointerDown={(event) => event.preventDefault()} type="button">Note</button>
			) : (
				<NoteForm act={act} done={() => setWriting(undefined)} part={writing.part} quote={writing.quote} />
			)}
		</div>
	);
}
