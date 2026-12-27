/** Select → annotate → append to the current Coding draft. Never captures the native whole-answer action. */
import { Composer } from "@earendil-works/elanor-react";
import { createPortal, useMe } from "@earendil-works/pi-roam/v1/web";
import type { ComposerButtonProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { useLayoutEffect, useRef, useState } from "react";
import { quoteSuffix } from "./draft.ts";
import {
	type Anchor,
	type Pick,
	anchorRange,
	observeTranscript,
	bounds,
	selected,
	shortcutTarget,
	transcriptFor,
} from "./transcript.ts";
import css from "./quote.module.css";

// Page lifetime only. No DOM references, no writes to the composer until a successful Append.
type Draft = Anchor & { note: string };
const pending = new Map<string, Draft>();

export function TranscriptQuote(props: ComposerButtonProps) {
	const me = useMe();
	const { session, conversation, workspace } = props.where;
	if (me?.kind !== "person" || !session || !conversation || workspace !== session) return null;
	const address = JSON.stringify([me.person, session, conversation]);
	return <Quote key={address} address={address} session={session} conversation={conversation} />;
}

function composing(event: KeyboardEvent) {
	return event.isComposing || event.keyCode === 229;
}

function locate(root: HTMLElement, range: Range | undefined, editing: boolean) {
	const { left, right, top, bottom } = bounds(root);
	if (right <= left || bottom <= top) return;
	const rect =
		range &&
		Array.from(range.getClientRects())
			.reverse()
			.find((r) => r.bottom > top && r.top < bottom && r.left < right && r.right > left);
	if (!rect && !editing) return;
	const width = Math.min(editing ? 388 : 82, right - left);
	const height = Math.min(editing ? (rect ? 58 : 108) : 42, bottom - top);
	const x = rect?.right ?? left,
		y = rect?.bottom ?? bottom;
	return {
		pinned: !rect,
		width,
		left: Math.max(left, Math.min(right - width, x + width <= right ? x : x - width)),
		top: Math.max(
			top,
			Math.min(bottom - height, y + height + 4 <= bottom ? y + 4 : (rect?.top ?? bottom) - height - 4),
		),
	};
}

function Quote({ address, session, conversation }: { address: string; session: string; conversation: string }) {
	const actions = Composer.useActions();
	const marker = useRef<HTMLSpanElement>(null);
	const input = useRef<HTMLInputElement>(null);
	const [draft, setDraft] = useState(() => pending.get(address));
	const [place, setPlace] = useState<ReturnType<typeof locate>>();
	const pick = useRef<Pick | undefined>(undefined);
	const editing = !!draft;
	const rootNow = () => marker.current && transcriptFor(marker.current, session, conversation);
	const save = (value: Draft) => {
		pending.set(address, value);
		setDraft(value);
	};
	const clear = () => {
		pending.delete(address);
		pick.current = undefined;
		setDraft(undefined);
		setPlace(undefined);
		window.getSelection()?.removeAllRanges();
	};
	const append = () => {
		if (!draft || pending.get(address) !== draft || !rootNow()) return;
		const addition = quoteSuffix(actions.getValue(), draft.text, draft.note);
		if (!addition || !actions.insert(addition, { at: "end" })) return;
		clear();
		actions.focus({ at: "end" });
	};
	const open = () => {
		const root = rootNow(),
			choice = pick.current;
		if (!root || !choice || pending.has(address)) return;
		const { kind, count, text, row, entry, fragment } = choice;
		save({ kind, count, text, row, entry, fragment, note: "" });
	};

	useLayoutEffect(() => {
		const resolveRange = (root: HTMLElement, choice: Anchor) => {
			const live = pick.current?.range;
			return live && !live.collapsed && root.contains(live.commonAncestorContainer)
				? live
				: anchorRange(root, choice, !editing);
		};
		const follow = () => {
			const choice = pending.get(address) ?? pick.current;
			if (!choice) return;
			const root = rootNow();
			if (!root) {
				setPlace(undefined);
				return;
			}
			const range = resolveRange(root, choice);
			setPlace(locate(root, range, editing));
		};
		const update = () => {
			if (editing) return;
			const root = rootNow();
			if (!root) return;
			// Replacing streamed DOM can collapse the selection without a new gesture.
			if (window.getSelection()?.isCollapsed) return;
			pick.current = selected(root);
			if (pick.current) follow();
			else setPlace(undefined);
		};
		const key = (event: KeyboardEvent) => {
			if (
				editing ||
				event.defaultPrevented ||
				composing(event) ||
				event.metaKey ||
				event.altKey ||
				event.ctrlKey ||
				event.shiftKey
			)
				return;
			if (event.key !== "q" && event.key !== "Escape") return;
			const root = rootNow();
			if (!root || !shortcutTarget(root, event.target)) return;
			if (event.key === "q") update();
			if (!pick.current || !locate(root, resolveRange(root, pick.current), false)) return;
			event.preventDefault();
			event.stopPropagation();
			if (event.key === "Escape") clear();
			else open();
		};
		const dismiss = (event: PointerEvent) => {
			if (!editing && pick.current && !(event.target instanceof Element && event.target.closest("[data-ampi-quote]"))) {
				pick.current = undefined;
				setPlace(undefined);
			}
		};
		let frame = 0;
		const schedule = () => {
			if (!frame && (editing || pick.current))
				frame = window.requestAnimationFrame(() => {
					frame = 0;
					follow();
				});
		};
		const stopWatching = observeTranscript(marker.current!, schedule);
		follow();
		document.addEventListener("selectionchange", update);
		document.addEventListener("pointerdown", dismiss, true);
		document.addEventListener("keydown", key, true);
		document.addEventListener("scroll", schedule, true);
		window.addEventListener("resize", schedule);
		window.visualViewport?.addEventListener("resize", schedule);
		window.visualViewport?.addEventListener("scroll", schedule);
		return () => {
			stopWatching();
			window.cancelAnimationFrame(frame);
			document.removeEventListener("selectionchange", update);
			document.removeEventListener("pointerdown", dismiss, true);
			document.removeEventListener("keydown", key, true);
			document.removeEventListener("scroll", schedule, true);
			window.removeEventListener("resize", schedule);
			window.visualViewport?.removeEventListener("resize", schedule);
			window.visualViewport?.removeEventListener("scroll", schedule);
		};
	}, [address, editing]);
	useLayoutEffect(() => {
		if (editing) input.current?.focus({ preventScroll: true });
	}, [editing, !!place]);

	return (
		<>
			<span ref={marker} style={{ display: "none" }} />
			{place &&
				createPortal(
					<div
						className={css.popup}
						style={{ left: place.left, top: place.top, width: place.width }}
						onKeyDown={(event) => {
							event.stopPropagation();
							if (event.key === "Enter" && event.target === input.current) {
								event.preventDefault();
								if (!composing(event.nativeEvent)) append();
							} else if (event.key === "Escape" && !composing(event.nativeEvent)) {
								event.preventDefault();
								clear();
							}
						}}
					>
						{draft ? (
							<>
								{place.pinned && <blockquote>{draft.text}</blockquote>}
								<div className={css.row}>
									<input
										ref={input}
										data-ampi-note=""
										aria-label="Quote note"
										placeholder="Optional note"
										autoComplete="off"
										value={draft.note}
										onChange={(e) => save({ ...draft, note: e.currentTarget.value })}
									/>
									<button type="button" data-ampi-append="" onClick={append}>
										Append
									</button>
									<button type="button" data-ampi-cancel="" onClick={clear}>
										Cancel
									</button>
								</div>
							</>
						) : (
							<button
								type="button"
								data-ampi-quote=""
								aria-label="Quote"
								aria-keyshortcuts="q"
								onMouseDown={(e) => e.preventDefault()}
								onClick={open}
							>
								Quote <kbd aria-hidden="true">q</kbd>
							</button>
						)}
					</div>,
					document.body,
				)}
		</>
	);
}
