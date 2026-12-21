// Purpose: the Rarebit pane: a conversation's owner messages and agent prose beside the session's transcript.
// Scope: placement, the conversation it reads (Main or a subagent's, `ConversationSwitch`) and the jump only;
// evidence/panel.tsx owns the reader (apps/ampi/docs/one-gui-views.md:257-270).
// Coding binds side panes to the session's main conversation (session-frame.tsx), so the pane chooses its own; the
// original AmPi read every thread, Workers' too.
import type { SessionId } from "@earendil-works/p4/v1";
import { type ConversationKey, conversationKey } from "@earendil-works/p4/v1/harness";
import { plugin, useMe } from "@earendil-works/p4/v1/web";
import { useSessionAgent } from "@earendil-works/p4/v1/web/sessions";
import { type SideCommandsProps, type SidePartProps, useSessionSide } from "@earendil-works/p4/v1/web/transcript";
import { useEffect, useRef, useSyncExternalStore } from "react";
import { ampiPlugin } from "../plugin.ts";
import { RarebitReader } from "../evidence/panel.tsx";
import type { EvidenceSource } from "../evidence/projection.ts";
import { useJump } from "./jump.ts";
import css from "./side.module.css";

/** The Rarebit pane's token (`~side/hc.ampi.rarebit`); side/parts.tsx registers it. */
export const RarebitPane = plugin(ampiPlugin.name).sidePart<undefined>("rarebit");

const lists = ["subagents", "archivedSubagents"] as const;

/**
 * A compact choice of the conversation a pane reads: Main, then the session's subagents by name (the hold Team reads),
 * archived ones last. Nothing while the session has none, or while the hold has not answered.
 */
export function ConversationSwitch({
	session,
	main,
	value,
	onChange,
}: {
	session: SessionId;
	main: ConversationKey;
	value: ConversationKey;
	onChange: (conversation: ConversationKey) => void;
}) {
	const hold = useSessionAgent(session, lists);
	if (hold.kind !== "ready") return null;
	const { subagents, archivedSubagents } = hold.held.data;
	const rows = [...subagents.rows, ...archivedSubagents.rows.map((row) => ({ ...row, archived: true }))];
	if (!rows.length) return null;
	const known = value === main || rows.some((row) => row.conversation === value);
	return (
		<label className={css.switch}>
			<span>Reading</span>
			<select
				data-ampi-conversation-switch=""
				value={value}
				onChange={(e) => onChange(e.currentTarget.value as ConversationKey)}
			>
				<option data-ampi-conversation={main} value={main}>
					Main
				</option>
				{rows.map((row) => (
					<option key={row.conversation} data-ampi-conversation={row.conversation} value={row.conversation}>
						{row.name || `Conversation ${row.conversation}`}
						{"archived" in row ? " · archived" : ""}
					</option>
				))}
				{!known && (
					<option data-ampi-conversation={value} value={value}>
						Conversation {value}
					</option>
				)}
			</select>
		</label>
	);
}

// The conversation each Rarebit pane reads, by area and session, so Team's Read can switch it. A pane's choice lives
// while it is mounted (Rarebit stays mounted while hidden) and is dropped when it closes: it opens again at Main.
const reading = new Map<string, ConversationKey>();
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
	listeners.add(listener);
	return () => listeners.delete(listener);
};
const readingKey = (area: string | undefined, session: SessionId) => `${area ?? ""}:${session}`;

/** Switch the area's Rarebit pane to `conversation` (Team's Read), before or after it mounts. */
export function readInRarebit(area: string | undefined, session: SessionId, conversation: ConversationKey) {
	reading.set(readingKey(area, session), conversation);
	for (const listener of listeners) listener();
}

export function RarebitSide({ session, conversation: main }: SidePartProps<undefined>) {
	const area = useSessionSide()?.area;
	const key = readingKey(area, session);
	const conversation = useSyncExternalStore(subscribe, () => reading.get(key) ?? main);
	const current = useRef(conversation);
	current.current = conversation;
	useEffect(() => {
		// Keep the choice across an effect replay; forget it when the pane closes.
		if (current.current !== main) reading.set(key, current.current);
		return () => {
			reading.delete(key);
		};
	}, [key, main]);
	const jump = useJump(session);
	// The address names the conversation the entry was written in: a fork inherits entries.
	const to = ({ origin, entry }: EvidenceSource) => ({
		conversation: conversationKey(origin),
		entry,
	});
	return (
		<section className={css.side} data-ampi-side="rarebit" aria-label="Rarebit">
			<RarebitReader
				key={conversation}
				reading={
					<ConversationSwitch
						session={session}
						main={main}
						value={conversation}
						onChange={(next) => readInRarebit(area, session, next)}
					/>
				}
				session={session}
				conversation={conversation}
				onSource={(source) => jump.open(to(source))}
				sourceHref={(source) => jump.href(to(source))}
			/>
		</section>
	);
}

/** The device's record that Rarebit was placed once for a person's session: after that the person's layout rules. */
export const placedKey = (person: string, session: string) => `hc.ampi.rarebit-placed:${person}:${session}`;

/**
 * Rarebit's `commands` (mounted once per session view with a side area): the first time this person shows this session
 * on this device, place Rarebit beside the transcript without taking the focus or the address. Never again after that,
 * so a person who closed it keeps it closed. Coding's area store is private, so the record is this device's
 * localStorage, keyed by person and session.
 */
export function RarebitPlacement({ session, open }: SideCommandsProps<undefined>) {
	const me = useMe();
	const person = me?.kind === "person" ? me.person : undefined;
	useEffect(() => {
		if (person === undefined) return;
		const key = placedKey(person, session);
		try {
			if (localStorage.getItem(key) !== null) return;
			localStorage.setItem(key, String(Date.now()));
		} catch {
			// No storage on this device: placing every time would fight a person's close, so place never.
			return;
		}
		open(undefined, { focus: false });
	}, [person, session, open]);
	return null;
}
