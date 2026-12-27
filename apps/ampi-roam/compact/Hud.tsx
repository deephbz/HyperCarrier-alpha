// Auto Compact for the conversation already on screen, shared by Coding and AmPi. Coding gets one quiet chip in the
// composer's footer row (beside Pi Roam's own figures) that opens a popover; the Rarebit pane's ⋯ menu draws the
// same panel inline, after a meter of the model window. Visual model: Pi Roam's composer figures (transcript plugin,
// figures.tsx) and hc-hud's ⟲ mark (packages/hc-hud/src/visual-language.mjs).
import { withAbortSignal } from "@earendil-works/pi-roam/v1";
import { AgentConversation } from "@earendil-works/pi-roam/v1/sessions";
import {
	type ConversationView,
	type LiveState,
	PageConnection,
	Popover,
	useAction,
	useHeld,
	useMe,
	usePopup,
	useRegistry,
} from "@earendil-works/pi-roam/v1/web";
import type { ComposerButtonProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { BudgetControls } from "../continuity/BudgetControls.tsx";
import { BudgetStatus } from "../continuity/contract.ts";
import { DiagnosticsLink } from "../diagnostics/Diagnostics.tsx";
import type { EvidenceTarget } from "../evidence/projection.ts";
import { CompactStatus, type Snapshot } from "./contract.ts";
import { display, type Progress, progress, shortTokens } from "./display.ts";
import css from "./hud.module.css";

export function ComposerHud({ where: { session, conversation } }: ComposerButtonProps) {
	return session && conversation ? <Visible session={session} conversation={conversation} coding /> : null;
}
export function Hud(target: EvidenceTarget) {
	return <Visible {...target} coding={false} />;
}
type Props = EvidenceTarget & { coding: boolean };
function Visible(target: Props) {
	const connection = useRegistry(PageConnection);
	const [visible, setVisible] = useState(false);
	useLayoutEffect(() => {
		const update = () => setVisible(!document.hidden);
		const hide = () => setVisible(false);
		update();
		document.addEventListener("visibilitychange", update);
		window.addEventListener("pagehide", hide);
		window.addEventListener("pageshow", update);
		return () => {
			document.removeEventListener("visibilitychange", update);
			window.removeEventListener("pagehide", hide);
			window.removeEventListener("pageshow", update);
			hide();
		};
	}, []);
	if (!visible || (connection !== undefined && connection !== "connected")) return null;
	return <Observed key={`${target.session}:${target.conversation}`} {...target} />;
}

function Observed({ session, conversation, coding }: Props) {
	const feed = useHeld(AgentConversation, { session, conversation }, ["view"]);
	const status = useHeld(CompactStatus, { session, conversation }, []);
	const me = useMe();
	const budget = useHeld(BudgetStatus, { session, conversation }, ["snapshot"]);
	const facts = budget.kind === "ready" && budget.held.can.read ? budget.held.data.snapshot : undefined;
	const intent =
		facts && (facts.phase !== "off" || facts.last || ((facts.ready || facts.serverDefault) && me?.kind === "person" && me.owner))
			? facts
			: undefined;
	const held = status.kind === "ready" ? status.held : undefined;
	const access = feed.kind === "ready" ? feed.held.can.read : undefined;
	const read = held?.can.read;
	const { overlap } = useAction(held);
	const view = feed.kind === "ready" && access ? (feed.held.data.view as ConversationView | null) : undefined;
	const valid = !!view && String(view.conversation.id) === conversation;
	const head = view?.entries.at(-1)?.id ?? view?.before;
	const agent = view?.docs["pi.agent"];
	const policy = useMemo(
		() => JSON.stringify([agent?.model, agent?.compaction]),
		[agent?.model, agent?.compaction],
	);
	const live = view?.docs["pi.live"] as LiveState | undefined;
	// A context read can materialize the active range. During a run, keep the last
	// settled head as the automatic refresh key; manual refresh still reads the current head.
	const busy = !!(live?.run || live?.generation || live?.tools?.length);
	const [settled, remember] = useState(head);
	useLayoutEffect(() => {
		if (!busy) remember(head);
	}, [busy, head]);
	const at = busy ? settled : head;
	const [revision, refresh] = useState(0);
	// Partial output only changes pi.live. Coalesce bursts of committed entries; never poll.
	const visit = useMemo(
		() => (valid && access && read ? { access, read, at, policy, revision } : undefined),
		[valid, access, read, at, policy, revision],
	);
	const [result, save] = useState<{ visit: typeof visit; snapshot: Snapshot | undefined }>();
	useEffect(() => {
		save(undefined);
		if (!visit) return;
		const task = new AbortController();
		const timer = setTimeout(async () => {
			const reply = await overlap((ctx) => visit.read.snapshot({}, withAbortSignal(task.signal, ctx)));
			if (!task.signal.aborted) save({ visit, snapshot: reply.kind === "done" ? reply.value : undefined });
		}, 120);
		return () => {
			clearTimeout(timer);
			task.abort();
		};
	}, [visit, overlap]);
	const current = result?.visit === visit ? result : undefined;
	const snapshot = current?.snapshot;
	const { compactions, compactionFailure } = live ?? {};
	const shown = useMemo(() => {
		const state = { ...(compactions && { compactions }), ...(compactionFailure && { compactionFailure }) };
		const applied = intent?.phase === "active" && intent.applied ? intent.budget : undefined;
		return {
			...display(state, snapshot),
			progress: progress(state, snapshot, {
				...(applied && { trigger: applied.trigger }),
			}),
		};
	}, [compactions, compactionFailure, snapshot, intent]);
	if (!valid || !view || !visit) return null;
	const panel = (
		<Panel
			coding={coding}
			shown={shown}
			loading={!current}
			snapshot={snapshot}
			stale={busy && !!snapshot && head !== snapshot.through}
			onRefresh={() => refresh((v) => v + 1)}
		>
			{intent && (
				<BudgetControls
					session={session}
					conversation={conversation}
					status={intent}
					last={shown.last}
					onRefresh={() => refresh((v) => v + 1)}
				/>
			)}
		</Panel>
	);
	if (coding) return <Chip progress={shown.progress}>{panel}</Chip>;
	return (
		<section data-compact-hud={shown.progress.state} className={css.inline}>
			{shown.meter && (
				<div
					className={css.window}
					data-compact-meter=""
					role="img"
					aria-label={shown.meter.description}
					title={shown.meter.description}
				>
					<span>Window</span>
					<span className={css.track}>
						<span className={css.fill} style={{ inlineSize: `${shown.meter.width}%` }} />
						{shown.meter.background !== undefined && (
							<span className={css.tick} style={{ insetInlineStart: `${shown.meter.background}%` }} />
						)}
						{shown.meter.blocking !== undefined && (
							<span className={css.tick} style={{ insetInlineStart: `${shown.meter.blocking}%` }} />
						)}
					</span>
					<span>
						{shown.meter.label} · {shown.meter.amount}
					</span>
				</div>
			)}
			{panel}
		</section>
	);
}

/** The composer's footer figure: ⟲, a short meter and "used/compacts at", or a state word; opens the panel above it. */
function Chip({ progress: p, children }: { progress: Progress; children: ReactNode }) {
	const popup = usePopup();
	// Focus lands on the panel, not its first field: opening it to read must not look like editing.
	const panel = useRef<HTMLDivElement>(null);
	const figures = p.state === "idle" || p.state === "unknown";
	return (
		<Popover.Root popup={popup}>
			<Popover.Trigger
				aria-label={p.description}
				className={css.chip}
				data-compact-hud={p.state}
				data-compact-chip=""
				title={p.description}
			>
				<span aria-hidden className={css.mark}>
					⟲
				</span>
				{figures && p.share !== undefined && (
					<span aria-hidden className={css.meter}>
						<span style={{ inlineSize: `${p.share * 100}%` }} />
					</span>
				)}
				<span className={css.figure} data-figure-value="">
					{p.chip}
				</span>
			</Popover.Trigger>
			<Popover.Portal>
				{/* Always above the chip: an expanding section scrolls inside the popover instead of moving it aside. */}
				<Popover.Positioner
					align="end"
					side="top"
					sideOffset={4}
					collisionPadding={8}
					collisionAvoidance={{ side: "none", align: "shift", fallbackAxisSide: "none" }}
				>
					<Popover.Popup className={css.popup} data-compact-popup="" initialFocus={panel} ref={panel}>
						{children}
					</Popover.Popup>
				</Popover.Positioner>
			</Popover.Portal>
		</Popover.Root>
	);
}

type Shown = ReturnType<typeof display> & { progress: Progress };

/** Header, bar and one status line; then the budget and the native policy behind a disclosure. */
function Panel({
	coding,
	shown,
	loading,
	snapshot,
	stale,
	onRefresh,
	children,
}: {
	coding: boolean;
	shown: Shown;
	loading: boolean;
	snapshot: Snapshot | undefined;
	stale: boolean;
	onRefresh: () => void;
	children: ReactNode;
}) {
	const { progress: p, tasks, retained, lines, last, label } = shown;
	const title = "Auto Compact";
	const line = loading
		? "Checking native context…"
		: !snapshot
			? "Context status unavailable."
			: p.state === "active" || p.state === "failed"
				? label
				: p.state === "off"
					? "Automatic compaction is off."
					: [
							p.at !== undefined && `Compacts at ${shortTokens(p.at)}`,
							p.used !== undefined && `≈${shortTokens(p.used)} used`,
						]
							.filter(Boolean)
							.join(" · ") || "Thresholds unknown.";
	return (
		<div data-compact-details="" data-compact-state={p.state} className={css.panel}>
			<header className={css.head}>
				{coding ? <Popover.Title className={css.title}>{title}</Popover.Title> : <span className={css.title}>{title}</span>}
				<span className={css.headline} data-compact-headline="">
					{p.headline}
				</span>
			</header>
			<span aria-hidden className={css.bar} data-tone={p.state}>
				{p.share !== undefined && <span style={{ inlineSize: `${p.share * 100}%` }} />}
			</span>
			<p className={css.status} data-compact-status="" {...(p.used !== undefined && { "data-compact-estimate": p.used })}>
				{line}
			</p>
			{tasks.map((task) => (
				<p key={task} className={css.muted}>
					{task}
				</p>
			))}
			{retained && <p className={css.muted}>{retained}</p>}
			<DiagnosticsLink spot={{ tab: "compaction" }}>{p.state === "failed" ? "What went wrong?" : "History and details"}</DiagnosticsLink>
			{children ?? (
				<>
					<p className={css.muted}>Pi Roam native settings</p>
					{last && <p className={css.muted}>{last}</p>}
				</>
			)}
			<details className={css.more} data-compact-native="">
				<summary>Native policy</summary>
				{stale && <p>Earlier snapshot · updates when the run settles.</p>}
				{lines.map((text) => (
					<p key={text}>{text}</p>
				))}
				<button
					type="button"
					className={css.link}
					aria-label="Refresh context status"
					disabled={loading}
					onClick={onRefresh}
				>
					Refresh policy
				</button>
			</details>
		</div>
	);
}
