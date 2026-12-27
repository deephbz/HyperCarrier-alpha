// The top session in Coding's rail: first of all, above New and Search, in place while the list scrolls. Pi Roam has no
// such place: its header parts scroll with the list and a collapsed rail hides them. So this header part, which stays
// mounted in every form of the rail, draws through a portal at the start of the sidebar or the phone's drawer. Where it
// finds neither (a later Pi Roam), it draws in its own place, below New: less fixed, never gone.
import { Tooltip } from "@earendil-works/elanor-react";
import { createPortal, useCommandKeys, useMessages } from "@earendil-works/pi-roam/v1/web";
import { useRoute } from "@earendil-works/pi-roam/v1/web/kit";
import { SessionMark } from "@earendil-works/pi-roam/v1/web/sessions";
import { WorkingMark } from "@earendil-works/pi-roam/v1/web/transcript";
import { useLayoutEffect, useRef, useState } from "react";
import { OpenTop, type Top, useFront, useTop } from "./front.ts";
import { TOP_GLYPH } from "./glyphs.ts";
import { messages } from "./messages.ts";
import styles from "./rail.module.css";

export function TopInRail() {
	const front = useFront();
	const top = useTop(front);
	const mark = useRef<HTMLSpanElement>(null);
	const [place, setPlace] = useState<HTMLElement | null>();
	useLayoutEffect(() => {
		const frame = mark.current?.closest("[data-coding-sidebar], [data-coding-drawer-kept]");
		// The frame's own part that holds the list: this stands before it (and before a collapsed rail's New).
		const list = [...(frame?.children ?? [])].find((child) => child.contains(mark.current));
		if (!frame || !list) return setPlace(null);
		const made = document.createElement("div");
		made.className = styles.place!;
		const spacer = frame.querySelector(":scope > [data-coding-title-row]");
		frame.insertBefore(made, spacer?.nextSibling ?? list);
		setPlace(made);
		return () => made.remove();
	}, []);
	const row = top === undefined || top.state === "gone" ? null : <Row top={top} />;
	return (
		<>
			<span data-front-door-apps={front?.apps?.map(({ app }) => app).join(" ")} hidden ref={mark} />
			{place ? createPortal(row, place) : place === null ? row : null}
		</>
	);
}

function Row({ top }: { readonly top: Top }) {
	const { t } = useMessages(messages);
	const route = useRoute();
	const keys = useCommandKeys(OpenTop);
	const { title, href, target, state, waiting } = top;
	const here =
		route.kind === "target" && route.target.kind === "workspace" && route.target.workspace === target.workspace;
	const said = [
		title,
		...(waiting ? [t("waiting", waiting)] : []),
		...(state === "working" || state === "failed" ? [t(state)] : []),
	];
	return (
		<Tooltip.Root>
			<Tooltip.Trigger
				render={
					// biome-ignore lint/a11y/useAnchorContent: the trigger renders the row inside it; the label names it.
					<a
						aria-current={here ? "page" : undefined}
						aria-label={said.join(", ")}
						className={styles.row}
						data-front-door-row={state}
						href={href}
					/>
				}
			>
				<span aria-hidden="true" className={styles.glyph}>
					{TOP_GLYPH.cells.map(([row, column, color]) => (
						<i data-color={color} key={`${row}:${column}`} style={{ gridArea: `${row + 1} / ${column + 1}` }} />
					))}
				</span>
				<span className={styles.name}>{title}</span>
				{state === "working" ? <WorkingMark className={styles.mark} working /> : null}
				{state === "failed" ? (
					<span className={styles.mark}>
						<SessionMark status="failed" />
					</span>
				) : null}
				{waiting ? <span className={styles.count}>{waiting}</span> : null}
			</Tooltip.Trigger>
			<Tooltip.Portal>
				<Tooltip.Positioner side="inline-end">
					<Tooltip.Popup>{keys === null ? title : `${title}  ${keys}`}</Tooltip.Popup>
				</Tooltip.Positioner>
			</Tooltip.Portal>
		</Tooltip.Root>
	);
}
