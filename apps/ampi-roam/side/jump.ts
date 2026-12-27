// Side panes cite committed entries in Coding's own transcript (Pi Roam docs/apps.md, “Searching sessions and messages”).
import type { SessionId } from "@earendil-works/pi-roam/v1";
import { CodingApp } from "@earendil-works/pi-roam/v1/coding";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { type Target, useLinks } from "@earendil-works/pi-roam/v1/web";
import { useMemo } from "react";

/** A fork can inherit entries. Cite the conversation that wrote the entry: `conversationKey(record.conversationId)`. */
export type JumpTarget = { readonly conversation: ConversationKey; readonly entry: number };
export type Jump = { href(to: JumpTarget): string; open(to: JumpTarget): void };

export function jumpPiece({ conversation, entry }: JumpTarget): readonly string[] {
	return ["~c", conversation, "~entry", String(entry)];
}

/**
 * Use `open` for an ordinary click and `href` for opening a new tab or copying the link. Unlike `replace`, `open`
 * renews the screen id even for the same address, so Coding reveals the entry again without another Back step.
 * The entry replaces `~side` in the URL, not the stored pane. On phones `keepMounted` keeps it behind Chat.
 */
export function useJump(session: SessionId): Jump {
	const links = useLinks();
	return useMemo(() => {
		const target: Target = { kind: "workspace", workspace: session };
		const to = (at: JumpTarget) => ({ kind: "app", app: CodingApp, piece: jumpPiece(at) }) as const;
		return {
			href: (at) => links.href(target, to(at)),
			open: (at) => links.open(target, to(at)),
		};
	}, [links, session]);
}
