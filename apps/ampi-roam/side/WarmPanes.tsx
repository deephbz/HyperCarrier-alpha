// One mounted Coding view, one wave of holds during idle time. Roam shares the live references with
// the actual panes. Only the two method results need a handoff; release them when any prerequisite leaves.
import { withAbortSignal } from "@earendil-works/pi-roam/v1";
import { AgentConversation, ConversationChoice, type SessionSummary } from "@earendil-works/pi-roam/v1/sessions";
import { type ConversationView, PageConnection, useAction, useHeld, useMe, useRegistry, useWorkspace } from "@earendil-works/pi-roam/v1/web";
import { useSessionAgent } from "@earendil-works/pi-roam/v1/web/sessions";
import { type SideCommandsProps, useSessionSide } from "@earendil-works/pi-roam/v1/web/transcript";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ChapterBuild, ChapterReader } from "../chapters/contract.ts";
import { FindHistory } from "../evidence/find-contract.ts";
import { Metrics } from "../metrics/contract.ts";
import { preview, usage } from "./predictions.ts";

type Target = Pick<SideCommandsProps<undefined>, "session" | "conversation">;

export function WarmPanes({ session, conversation }: Target) {
	const area = useSessionSide()?.area;
	const connection = useRegistry(PageConnection);
	const [idle, ready] = useState(false);
	useEffect(() => {
		if (typeof requestIdleCallback === "function") {
			const id = requestIdleCallback(() => ready(true), { timeout: 500 });
			return () => cancelIdleCallback(id);
		}
		const id = setTimeout(() => ready(true), 50);
		return () => clearTimeout(id);
	}, []);
	if (!idle || !area || (connection !== undefined && connection !== "connected")) return null;
	return <Warm key={session + ":" + conversation} area={area} session={session} conversation={conversation} />;
}

function Warm({ session, conversation, area }: Target & { area: string }) {
	const me = useMe();
	const owner = me?.kind === "person" && me.owner;
	const target = { session, conversation };
	const roster = useSessionAgent(session, ["subagents", "archivedSubagents"]);
	if (roster.kind === "ready") {
		void roster.held.data.subagents;
		void roster.held.data.archivedSubagents;
	}
	useHeld(FindHistory, target, []); // Grant only. A search never runs until submitted.
	const workspace = useWorkspace(session, ["info", "activity"]);
	const place = workspace.kind === "ready" ? workspace.held.data.info : undefined;
	const summary = workspace.kind === "ready" ? workspace.held.data.activity.summary as SessionSummary | null : undefined;
	const feed = useHeld(AgentConversation, target, ["view"]);
	const read = feed.kind === "ready" ? feed.held.can.read : undefined;
	const send = feed.kind === "ready" ? feed.held.can.send : undefined;
	const view = feed.kind === "ready" ? feed.held.data.view as ConversationView | null : undefined;
	const last = view?.entries.at(-1)?.id;
	const arc = useHeld(ChapterReader, target, ["snapshot"]);
	const snapshot = arc.kind === "ready" ? arc.held.data.snapshot : undefined;
	const reader = arc.kind === "ready" ? arc.held.can.read : undefined;
	const choice = useHeld(ConversationChoice, owner ? target : undefined, ["model"]);
	const model = choice.kind === "ready" ? choice.held.data.model : undefined;
	const writer = useHeld(ChapterBuild, owner ? {} : undefined, []);
	const build = writer.kind === "ready" ? writer.held : undefined;
	const metrics = useHeld(Metrics, owner ? {} : undefined, []);
	const index = metrics.kind === "ready" ? metrics.held : undefined;
	const { overlap: inspect } = useAction(build);
	const { overlap: timeline } = useAction(index);

	const present = place?.present && place.workspace === session && String(view?.conversation.id) === conversation;
	useLayoutEffect(() => {
		if (!present || !read || !index) return;
		return usage.start(area, { session, grant: index.plain }, async (signal) => {
			const result = await timeline((ctx) => index.plain.timeline({ sessions: [session] }, withAbortSignal(signal, ctx)));
			return result.kind === "done" ? result.value : undefined;
		});
	}, [area, present, session, read, index, timeline]);

	// Inspect only once per visit, never on every appended entry. An append, model or revision change drops
	// the offer. The worker checks the same facts again before a paid call, only on explicit confirmation.
	const tried = useRef(false);
	const busy = summary?.run === "busy" || snapshot?.status === "building";
	const revision = snapshot?.revision ?? 0;
	useLayoutEffect(() => {
		if (!present || !read || !send || !reader || !build || !model || !last || busy || tried.current) return;
		return preview.start(area, { session, conversation, grant: build.plain }, async (signal) => {
			const result = await inspect((ctx) => build.plain.preview({ session, conversation }, withAbortSignal(signal, ctx)));
			if (signal.aborted) return;
			tried.current = true;
			const offer = result.kind === "done" ? result.value : null;
			if (!offer || "unavailable" in offer || offer.revision !== revision || offer.through !== last ||
				offer.provider !== model.provider || offer.model !== model.model) return;
			return offer;
		});
	}, [area, present, session, conversation, read, send, reader, build, model, last, busy, revision, inspect]);
	return null;
}
