// Purpose: the Arc pane: the conversation's saved chapters beside its transcript.
// Scope: placement, the conversation it reads (Main or a subagent's) and the citation jump only; chapters/ChapterPanel.tsx owns reading and building.
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import type { SidePartProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { type MouseEvent, useState } from "react";
import { ChapterPanel } from "../chapters/ChapterPanel.tsx";
import { useJump } from "./jump.ts";
import { ConversationSwitch } from "./Rarebit.tsx";
import css from "./side.module.css";

/** The writer conversation and entry of a Coding message address (`…/~c/<key>/~entry/<n>?…`), else none. */
export function citedEntry(href: string | null) {
	const [, key, entry] = href?.match(/~c\/([^/?#]+)\/~entry\/(\d+)(?:[?#]|$)/) ?? [];
	return key && entry
		? {
				conversation: decodeURIComponent(key) as ConversationKey,
				entry: Number(entry),
			}
		: undefined;
}

export function ArcSide({ session, conversation: main }: SidePartProps<undefined>) {
	// The pane's own choice (Main or a subagent's), kept while it is mounted. The chapters contract takes any of them.
	const [conversation, choose] = useState(main);
	const jump = useJump(session);
	// ChapterPanel draws citations as plain anchors to Coding's `~c/<origin>/~entry/<n>`. A plain press takes the shared
	// jump instead, so a repeated press reveals again; a modified press keeps the anchor's own move (new tab, copy).
	function cite(event: MouseEvent<HTMLElement>) {
		if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
		const anchor = (event.target as Element).closest?.("a[data-arc-citation]");
		const to = anchor && citedEntry(anchor.getAttribute("href"));
		if (!to) return;
		event.preventDefault();
		jump.open(to);
	}
	// What the Arc is (a model interpretation whose citations open the transcript) is the status label's title in
	// ChapterPanel, as the original kept the pane to its status line (apps/ampi/web/src/views/arc/ArcPanel.tsx).
	return (
		// biome-ignore lint/a11y/useKeyWithClickEvents: delegated from the citation anchors, which keep their own keys.
		<section className={css.side} data-ampi-side="arc" aria-label="Arc" onClick={cite}>
			<ConversationSwitch session={session} main={main} value={conversation} onChange={choose} />
			<ChapterPanel session={session} conversation={conversation} />
		</section>
	);
}
