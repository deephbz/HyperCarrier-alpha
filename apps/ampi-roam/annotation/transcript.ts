/** Coding DOM adapter pinned to b807b284b: session-frame, session-strip, pane-splits, transcript-view,
 * virtual-list, rows/{answer,user,thought,call}-row and composer. Do not guess from CSS classes. */
const paneSelector = "[data-pane-body],[data-coding-strip-body]";
const mainPane = '[data-pane-body][data-pane="transcript"],[data-coding-strip-body="transcript"]';
const side =
	"[data-coding-view],[data-coding-strip-kept],[data-pane-kept],[data-transcript-steps],[data-transcript-context],[hidden],[inert],[aria-hidden=true]";
const chrome =
	"button,input,textarea,select,summary,time,svg,[role=button]:not([data-transcript-bubble-menu]),[role=menuitem],[role=textbox],[contenteditable=true],[data-transcript-actions],[data-transcript-answer-foot],[data-transcript-sender],[data-transcript-drawn],[data-transcript-step-row],[data-transcript-entry],[data-transcript-images]";
const entrySelector =
	"[data-transcript-answer],[data-transcript-user],[data-transcript-call],[data-open]:has(> * [data-transcript-thought-row][aria-expanded=true])";
const rowSelector = "[data-row-key]";

function only(root: Element, selector: string) {
	const matches = root.querySelectorAll<HTMLElement>(selector);
	return matches.length === 1 ? matches[0] : undefined;
}

/** A mounted, writable composer and its single main transcript must agree on the place. */
export function transcriptFor(marker: HTMLElement, session: string, conversation: string): HTMLElement | undefined {
	const frame = marker.closest<HTMLElement>("[data-coding-session]");
	if (
		!marker.isConnected ||
		!session ||
		!conversation ||
		frame?.dataset.codingSession !== session ||
		marker.closest(side)
	)
		return;
	const pane = only(frame, mainPane);
	if (!pane || marker.closest(paneSelector) !== pane || !marker.closest("[data-composer-below]")) return;
	const prompt = only(pane, "[data-composer] [data-message]");
	if (
		!prompt?.matches("[contenteditable=true]") ||
		prompt.closest(`${side},[data-disabled],[data-readonly],[aria-disabled=true],[aria-readonly=true]`)
	)
		return;
	const root = only(pane, "[data-transcript]");
	if (root?.dataset.transcript !== conversation || root.closest(side) || !only(root, "[data-transcript-scroller]"))
		return;
	return root;
}

export function shortcutTarget(root: HTMLElement, target: EventTarget | null) {
	return (
		target === document.body ||
		(target instanceof Element &&
			(root.contains(target) || target === root.closest(paneSelector)) &&
			!target.closest(`${chrome},${side},a[href]`))
	);
}

function bodies(entry: HTMLElement): HTMLElement[] {
	if (entry.matches("[data-transcript-answer]")) {
		const markdown = only(entry, "[data-transcript-markdown]");
		return markdown ? [markdown] : [];
	}
	if (entry.matches("[data-transcript-user]")) {
		return Array.from(
			entry.querySelectorAll<HTMLElement>(
				"p,[data-transcript-quoted],[data-transcript-agent-output] [data-transcript-markdown]",
			),
		).filter((body) => !body.parentElement?.closest("[data-transcript-quoted],[data-transcript-markdown]"));
	}
	if (entry.matches("[data-transcript-call]")) return Array.from(entry.querySelectorAll<HTMLElement>("pre"));
	const id = only(entry, "[data-transcript-thought-row]")?.getAttribute("aria-controls");
	return id
		? Array.from(entry.children).filter((el): el is HTMLElement => el instanceof HTMLElement && el.id === id)
		: [];
}

function clip(range: Range, element: Element) {
	const part = document.createRange();
	part.selectNodeContents(element);
	if (range.compareBoundaryPoints(Range.START_TO_START, part) > 0)
		part.setStart(range.startContainer, range.startOffset);
	if (range.compareBoundaryPoints(Range.END_TO_END, part) < 0) part.setEnd(range.endContainer, range.endOffset);
	return part;
}

/** Read text in place. Never clone selected markup, run custom elements or load resources. */
function prose(body: HTMLElement, selection: Range) {
	let text = "",
		gap = 0;
	const visit = (node: Node) => {
		if (!selection.intersectsNode(node)) return;
		if (node instanceof Text) {
			const part = node.data.slice(
				node === selection.startContainer ? selection.startOffset : 0,
				node === selection.endContainer ? selection.endOffset : undefined,
			);
			if (!part) return;
			if (text && gap) text += "\n".repeat(gap);
			text += part;
			gap = 0;
			return;
		}
		if (!(node instanceof HTMLElement) || node.matches(`${side},${chrome},script,style,details:not([open])`)) return;
		const style = getComputedStyle(node);
		if (style.display === "none" || style.visibility !== "visible") return;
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

function entryKind(entry: HTMLElement) {
	return entry.matches("[data-transcript-answer]")
		? "answer"
		: entry.matches("[data-transcript-user]")
			? "user"
			: entry.matches("[data-transcript-call]")
				? "call"
				: "thought";
}

export type Anchor = {
	kind: string;
	count: number;
	text: string;
	row: string;
	entry: number;
	fragment: number;
};
export type Pick = Anchor & { range: Range };

/** Both edges belong to this transcript. A triple click can include the next row's empty leading boundary. */
export function selected(root: HTMLElement): Pick | undefined {
	const selection = window.getSelection();
	if (
		!selection ||
		selection.rangeCount !== 1 ||
		selection.isCollapsed ||
		!root.matches("[data-transcript]") ||
		root.closest(side)
	)
		return;
	const range = selection.getRangeAt(0);
	const scroller = only(root, "[data-transcript-scroller]");
	if (!scroller?.contains(range.commonAncestorContainer)) return;
	const element = (node: Node) => (node instanceof Element ? node : node.parentElement);
	const start = element(range.startContainer),
		end = element(range.endContainer);
	if (!start || !end || start.closest(`${chrome},${side}`) || end.closest(`${chrome},${side}`)) return;
	const all = range.toString().trim();
	if (!all) return;
	const row = start.closest<HTMLElement>(rowSelector);
	if (!row?.dataset.rowKey || !end.closest(rowSelector) || clip(range, row).toString().trim() !== all) return;
	const entries = Array.from(row.querySelectorAll<HTMLElement>(entrySelector));
	const candidates = entries.filter(
		(entry) => range.intersectsNode(entry) && clip(range, entry).toString().trim() === all,
	);
	const entry = candidates[0];
	if (!entry || candidates.length !== 1 || entry.closest(`${side},${chrome}`)) return;
	const parts = bodies(entry).flatMap((body, fragment) => {
		if (
			!range.intersectsNode(body) ||
			!body.getClientRects().length ||
			body.closest(`${side},${chrome},details:not([open])`)
		)
			return [];
		const part = clip(range, body);
		const text = prose(body, part);
		return text.trim() ? [{ text, fragment, range: part }] : [];
	});
	const last = parts.at(-1);
	if (!last) return;
	return {
		kind: entryKind(entry),
		count: entries.length,
		text: parts.map((p) => p.text).join("\n\n"),
		row: row.dataset.rowKey,
		entry: entries.indexOf(entry),
		fragment: last.fragment,
		range: last.range,
	};
}

/** Re-find the selected line after stream replacement. This affects placement only, never the captured quote. */
export function anchorRange(root: HTMLElement, pick: Anchor, allowReplaced: boolean): Range | undefined {
	const row = Array.from(root.querySelectorAll<HTMLElement>(rowSelector)).find((el) => el.dataset.rowKey === pick.row);
	const entry = row?.querySelectorAll<HTMLElement>(entrySelector)[pick.entry];
	const body = entry && entryKind(entry) === pick.kind && bodies(entry)[pick.fragment];
	if (!body || body.closest(`${side},${chrome}`)) return;
	const walker = document.createTreeWalker(body, window.NodeFilter.SHOW_TEXT);
	const nodes: Text[] = [];
	for (let n = walker.nextNode(); n; n = walker.nextNode())
		if (!n.parentElement?.closest(`${side},${chrome}`)) nodes.push(n as Text);
	const line = pick.text.split("\n").at(-1)!.trim();
	const at = nodes
		.map((node) => node.data)
		.join("")
		.lastIndexOf(line);
	const range = document.createRange();
	if (at < 0) {
		// A replaced selection can still offer q at the same body. An open note must
		// instead show the original excerpt, never point at unrelated replacement text.
		if (!allowReplaced || row?.querySelectorAll(entrySelector).length !== pick.count) return;
		range.selectNodeContents(body);
		return range;
	}
	let offset = at + line.length;
	for (const node of nodes) {
		if (offset <= node.length) {
			range.setStart(node, Math.max(0, offset - line.length));
			range.setEnd(node, offset);
			return range;
		}
		offset -= node.length;
	}
}

export function bounds(root: HTMLElement) {
	const box = only(root, "[data-transcript-scroller]")!.getBoundingClientRect();
	const view = window.visualViewport;
	const x = view?.offsetLeft ?? 0,
		y = view?.offsetTop ?? 0;
	return {
		left: Math.max(box.left, x),
		top: Math.max(box.top, y),
		right: Math.min(box.right, x + (view?.width ?? window.innerWidth)),
		bottom: Math.min(box.bottom, y + (view?.height ?? window.innerHeight)),
	};
}

/** Pane moves, availability changes and streaming can all reflow the anchor without scrolling. */
export function observeTranscript(marker: HTMLElement, schedule: () => void) {
	const watch = new MutationObserver(schedule);
	const sizes = new ResizeObserver(schedule);
	const frame = marker.closest("[data-coding-session]");
	if (frame) {
		watch.observe(frame, {
			childList: true,
			characterData: true,
			subtree: true,
			attributes: true,
			attributeFilter: [
				"data-pane",
				"data-pane-kept",
				"data-coding-strip-body",
				"contenteditable",
				"hidden",
				"inert",
				"aria-hidden",
				"aria-readonly",
				"aria-disabled",
			],
		});
		sizes.observe(frame);
	}
	const pane = marker.closest(paneSelector);
	const scroller = pane && only(pane, "[data-transcript-scroller]");
	if (scroller) sizes.observe(scroller);
	return () => {
		watch.disconnect();
		sizes.disconnect();
	};
}
