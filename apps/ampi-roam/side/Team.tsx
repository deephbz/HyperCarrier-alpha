// Purpose: the Team pane: this session's subagents and their run states beside its transcript. Read-only.
// Scope: placement, the empty state, the native opener and Read (in this area's Rarebit pane); team/TeamPanel.tsx owns the roster.
import { useSessionAgent } from "@earendil-works/pi-roam/v1/web/sessions";
import { type SidePartProps, useOpenConversation, useSessionSide } from "@earendil-works/pi-roam/v1/web/transcript";
import { DiagnosticsLink } from "../diagnostics/Diagnostics.tsx";
import { TeamPanel } from "../team/TeamPanel.tsx";
import { RarebitPane, readInRarebit } from "./Rarebit.tsx";
import css from "./side.module.css";

const lists = ["subagents", "archivedSubagents"] as const;

export function TeamSide({ session, conversation }: SidePartProps<undefined>) {
	// A member opens where Roam views a subagent: its own tab of this area. Outside such a host a member is plain text.
	const open = useOpenConversation();
	// Read: switch this area's Rarebit pane to the member and show it. Only inside an area.
	const side = useSessionSide();
	// The same hold TeamPanel reads, so the pane can say why it is empty.
	const hold = useSessionAgent(session, lists);
	// Both lists read on every render: a short-circuit would leave one subscribed but unread.
	const members =
		hold.kind === "ready"
			? hold.held.data.subagents.rows.length + hold.held.data.archivedSubagents.rows.length
			: undefined;
	const none = members === 0;
	return (
		<section className={css.side} data-ampi-side="team" aria-label="Team">
			{hold.kind === "loading" && <p role="status">Reading the team…</p>}
			{none && <p role="status">This session has no subagents.</p>}
			<TeamPanel
				session={session}
				conversation={conversation}
				onChoose={open && ((key) => open(key as Parameters<typeof open>[0]))}
				onRead={
					side &&
					((key) => {
						readInRarebit(side.area, session, key as Parameters<typeof readInRarebit>[2]);
						side.open(RarebitPane);
					})
				}
			/>
			<p className={css.note}>Run state only. Idle does not mean the assignment is done.</p>
			{!!members && <DiagnosticsLink spot={{ tab: "team" }}>Is anything stuck?</DiagnosticsLink>}
		</section>
	);
}
