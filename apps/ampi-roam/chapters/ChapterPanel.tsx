// One saved Arc per native conversation. Reading, following sources and expanding never request inference.
import type { SessionId } from "@earendil-works/pi-roam/v1";
import { CodingApp } from "@earendil-works/pi-roam/v1/coding";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { NO_TIME } from "@earendil-works/pi-roam/v1";
import type { ConversationInfo } from "@earendil-works/pi-roam/v1/sessions";
import { PageConnection, useHeld, useLinks, useMe, useRegistry } from "@earendil-works/pi-roam/v1/web";
import { useSessionAgent } from "@earendil-works/pi-roam/v1/web/sessions";
import { Component, createRef, useId, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { ChapterBuild, ChapterReader, type ChapterSnapshot } from "./contract.ts";
import { BuildControls } from "./BuildControls.tsx";
import { ChapterTimeline } from "./ChapterTimeline.tsx";
import { STATES, type ArcReceipt, type Bullet, type Claim, type Point, type Cite } from "./shared.ts";
import css from "./chapters.module.css";

type Props = { session: SessionId; conversation: ConversationKey; latestEntry?: number };
type Evidence = { session: SessionId; origins: ChapterSnapshot["origins"] };
// The original's figures (apps/ampi/web/src/util.ts): "183k", "1.2k", "$5.89", "$0".
const money = (n: number) => (n === 0 ? "$0" : n < 0.01 ? "<$0.01" : "$" + n.toFixed(2));
const tokens = (n: number) =>
	n < 1000 ? String(n) : n < 1_000_000 ? (n / 1000).toFixed(n < 10_000 ? 1 : 0) + "k" : (n / 1_000_000).toFixed(1) + "M";
/** What the Arc is, on the status label's hover: the original said it nowhere on screen; Roam keeps it one hover away. */
const KIND =
	"Model interpretation: a summary written at build time, not live Inbox requests. Each citation opens its entry in the transcript.";
const clock = (at: number) =>
	new Date(at).toLocaleTimeString([], { hour12: false, hour: "2-digit", minute: "2-digit" });

function Citations({ session, origins, cites }: Evidence & { cites: Cite[] }) {
	const links = useLinks();
	return (
		<>
			{cites.map(({ id, quote }, index) => {
				const origin = origins[id];
				if (!origin)
					return (
						<span className={css.meta} key={index}>
							{" "}
							Source #{id} unavailable
						</span>
					);
				const href = links.href(
					{ kind: "workspace", workspace: session },
					{ kind: "app", app: CodingApp, piece: ["~c", origin, "~entry", id] },
				);
				return (
					<a
						key={index}
						data-arc-citation={id}
						data-pi-roam-reactivate=""
						href={href}
						className={css.cite}
						title={quote}
						aria-label={`Conversation ${origin}, entry ${id}: ${quote}`}
					>
						<span>#{id}</span>
					</a>
				);
			})}
		</>
	);
}

const fields = ["snapshot"] as const;
const messages: Record<ChapterSnapshot["status"], string> = {
	building: "Building Arc…",
	done: "",
	partial: "Partial Arc. Continue to cover more messages.",
	failed: "Build failed.",
	uncertain: "Build outcome unknown. Another build may repeat the charge.",
	stale: "Source changed. Review a new preview.",
	busy: "Another build is busy.",
	empty: "No eligible messages.",
};

export function ChapterPanel(props: Props) {
	return (
		<section className={css.panel} aria-label="Arc" data-ampi-arc="">
			<Reader key={props.session + ":" + props.conversation} {...props} />
		</section>
	);
}

function Reader({ session, conversation, latestEntry }: Props) {
	const hold = useHeld(ChapterReader, { session, conversation }, fields);
	// Start both holds together even on a direct Arc address, before session idle time.
	const me = useMe();
	const writer = useHeld(ChapterBuild, me?.kind === "person" && me.owner ? {} : undefined, []);
	const connection = useRegistry(PageConnection);
	const offline = connection !== undefined && connection !== "connected";
	if (hold.kind === "loading") return <small role="status">Reading the saved Arc…</small>;
	if (hold.kind !== "ready" || !hold.held.can.read) return <small>Arc unavailable.</small>;
	const { snapshot } = hold.held.data;
	const receipt = snapshot?.receipt;
	const failed = snapshot?.status === "failed" || snapshot?.status === "uncertain";
	return (
		<ReadingPlace revision={snapshot?.revision}>
			<div className={css.status}>
				<span className={css.meta}>
					{receipt && snapshot ? (
						<>
							<span data-arc-status="" title={`Built ${fullTime(receipt.builtAt)}. ${KIND}`}>
								Arc · built {time(receipt.builtAt)}
							</span>
							<br />
							Covers {receipt.asOfCount.toLocaleString()} of {snapshot.count.toLocaleString()} messages · through #
							{receipt.asOf}
							{!offline &&
								latestEntry !== undefined &&
								latestEntry > snapshot.through &&
								" · newer entries available"}
						</>
					) : (
						<span data-arc-status="" title={KIND}>
							{offline ? "No saved Arc received" : "Arc not built"}
						</span>
					)}
				</span>
				<BuildControls session={session} conversation={conversation} snapshot={snapshot} held={writer.kind === "ready" ? writer.held : undefined} />
			</div>
			{offline && <p className={css.meta}>Disconnected. Showing the last received state.</p>}
			{snapshot && messages[snapshot.status] && (
				<p className={failed ? css.error : css.meta} role="status">
					{messages[snapshot.status]}
					{failed && receipt && " Showing the last saved Arc."}
				</p>
			)}
			{snapshot && receipt ? (
				<Contents session={session} conversation={conversation} receipt={receipt} snapshot={snapshot} />
			) : (
				<p className={css.meta}>Build an Arc to see the goal, chapters and key points from this conversation.</p>
			)}
		</ReadingPlace>
	);
}

// Restore a surviving visible chapter when newer chapters are inserted above it.
class ReadingPlace extends Component<{ revision?: number; children: ReactNode }, { failed: boolean }> {
	state = { failed: false };
	root = createRef<HTMLDivElement>();
	static getDerivedStateFromError() {
		return { failed: true };
	}
	getSnapshotBeforeUpdate(previous: { revision?: number }) {
		if (previous.revision === this.props.revision) return null;
		const root = this.root.current;
		if (!root) return null;
		let scroller = root.parentElement;
		while (scroller && !/(auto|scroll)/.test(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement;
		if (!scroller || !scroller.scrollTop) return null;
		const top = scroller.getBoundingClientRect().top;
		for (const row of root.querySelectorAll<HTMLElement>("[data-arc-place]")) {
			const rect = row.getBoundingClientRect();
			if (rect.bottom > top && rect.top < top + scroller.clientHeight) return { scroller, row, y: rect.top };
		}
		return null;
	}
	componentDidUpdate(_prev: unknown, _state: unknown, anchor: ReturnType<ReadingPlace["getSnapshotBeforeUpdate"]>) {
		if (anchor?.row.isConnected) anchor.scroller.scrollTop += anchor.row.getBoundingClientRect().top - anchor.y;
	}
	render() {
		return this.state.failed ? (
			<div role="alert">
				Arc could not be displayed.{" "}
				<button className={css.btn} onClick={() => this.setState({ failed: false })}>
					Retry view
				</button>
			</div>
		) : (
			<div ref={this.root}>{this.props.children}</div>
		);
	}
}

const time = (at: string | null) =>
	at !== null && Number.isFinite(Date.parse(at)) ? clock(Date.parse(at)) : "time unavailable";
const fullTime = (at: string | null) =>
	at !== null && Number.isFinite(Date.parse(at)) ? new Date(at).toLocaleString() : "time unavailable";
const KINDS = { request: "Requests", decision: "Decisions", rule: "Rules", confusion: "Confusions" };
function ClaimText({ claim, ...evidence }: { claim: Claim } & Evidence) {
	return (
		<>
			{claim.text}
			<Citations cites={claim.cites} {...evidence} />
		</>
	);
}
function Bullets({ bullets, ...evidence }: { bullets: Bullet[] } & Evidence) {
	return (
		<ul>
			{bullets.map((b, i) => (
				<li key={i}>
					<ClaimText claim={b} {...evidence} />
					{b.children?.length ? <Bullets bullets={b.children} {...evidence} /> : null}
				</li>
			))}
		</ul>
	);
}
// A kept item keeps its previous version because a recent Build could not update it.
const Kept = ({ kept }: { kept?: boolean }) =>
	kept ? <p className={css.kept}>May be out of date: a recent Build could not update this.</p> : null;
function PointItem({
	point: p,
	chapter = false,
	kept,
	...evidence
}: { point: Point; chapter?: boolean; kept?: boolean } & Evidence) {
	return (
		<article className={css.point} data-point={p.id}>
			<strong>
				{chapter && <span className={css.meta}>{p.chapter} · </span>}
				{p.title}
			</strong>
			<span className={css.pointState}>
				{p.needsYou
					? p.state === "confirm"
						? "Confirm or reverse"
						: p.state === "blocked"
							? "Unblock"
							: "Answer"
					: p.state}
			</span>
			<div>
				{p.text}
				<Citations cites={p.cites} {...evidence} />
			</div>
			<Kept kept={kept} />
		</article>
	);
}

// The original's live line under the Now title (apps/ampi/web/src/views/arc/ArcPanel.tsx:116), from the conversation's
// native run (the sessions plugin's `ConversationInfo`: Main and live subagents in `conversations`, archived ones in
// `archivedSubagents`). Idle is not done.
const runLists = ["conversations", "archivedSubagents"] as const;
function liveLine(row: Pick<ConversationInfo, "run" | "lastActivityAt"> | undefined) {
	if (!row) return "Live Session state unavailable.";
	const last = row.lastActivityAt === NO_TIME ? "" : ` · last activity ${clock(row.lastActivityAt)}`;
	switch (row.run.kind) {
		case "busy":
			return "The agent is working.";
		case "idle":
			return `The agent is idle${last}.`;
		case "failed":
			return `The agent's last run failed${last}.`;
		case "stopped":
			return `The agent was stopped${last}.`;
	}
}
function LiveLine({ session, conversation }: { session: SessionId; conversation: ConversationKey }) {
	const hold = useSessionAgent(session, runLists);
	const data = hold.kind === "ready" ? hold.held.data : undefined;
	const row =
		data?.conversations.rows.find((c) => c.conversation === conversation) ??
		data?.archivedSubagents.rows.find((c) => c.conversation === conversation);
	return (
		<p className={css.meta} data-arc-live={row?.run.kind ?? "unavailable"}>
			{liveLine(row)}
		</p>
	);
}

function Contents({
	session,
	conversation,
	snapshot,
	receipt,
}: {
	session: SessionId;
	conversation: ConversationKey;
	snapshot: ChapterSnapshot;
	receipt: ArcReceipt;
}) {
	const evidence = { session, origins: snapshot.origins };
	const prefix = useId();
	const lostNeeds = receipt.drops?.filter((d) => d.needsYou).length ?? 0;
	const [unit, setUnit] = useState<1 | 2>(1);
	const [opened, setOpened] = useState<Set<number>>(() => new Set());
	const [hover, setHover] = useState<number>();
	const [flash, setFlash] = useState<{ n: number; key: number }>();
	const [kind, setKind] = useState<Point["kind"]>("request");
	const [chosen, setScope] = useState<number | "all">("all");
	const rows = useRef(new Map<number, HTMLButtonElement>());
	const boards = useRef<HTMLElement>(null);
	const current = receipt.chapters.at(-1);
	const byChapter = new Map<number, Point[]>();
	for (const point of receipt.points) {
		const group = byChapter.get(point.chapter);
		if (group) group.push(point);
		else byChapter.set(point.chapter, [point]);
	}
	const scope = receipt.chapters.some((c) => c.n === chosen) ? chosen : "all";
	const points = receipt.points.filter((p) => scope === "all" || p.chapter === scope);
	const selected = points.filter((p) => p.kind === kind);
	const needs = receipt.points
		.filter((p) => p.needsYou)
		.sort((a, b) => {
			const rank = (p: Point) => (p.state === "blocked" ? 0 : p.state === "confirm" ? 1 : 2);
			return rank(a) - rank(b) || Date.parse(a.firstAt) - Date.parse(b.firstAt);
		});

	const reveal = (el?: HTMLElement | null) => {
		el?.focus({ preventScroll: true });
		el?.scrollIntoView({ block: "center" });
	};
	const openBand = (n: number) => {
		setOpened((old) => new Set([...old, n]));
		reveal(rows.current.get(n));
	};
	const toggle = (n: number) => {
		setOpened((old) => {
			const next = new Set(old);
			if (next.has(n)) next.delete(n);
			else next.add(n);
			return next;
		});
		setFlash((old) => ({ n, key: (old?.key ?? 0) + 1 }));
	};

	return (
		<>
			{receipt.drops?.map((d) => (
				<p className={css.error} key={d.id}>
					{d.needsYou ? "Needs you · " : ""}Not added: {d.title} · {d.reason} (#{d.from}–#{d.to})
				</p>
			))}
			{receipt.builds.at(-1)?.repairs.map((repair, i) => (
				<p className={css.kept} key={i}>
					Build repair: {repair}
				</p>
			))}
			<h2>Now{current && <span> · chapter {current.n}</span>}</h2>
			<section className={css.now} aria-label="Now" data-arc-place="now">
				{current && <strong className={css.nowLabel}>{current.label}</strong>}
				<LiveLine session={session} conversation={conversation} />
				<p>
					<ClaimText claim={receipt.now} {...evidence} />
				</p>
				<Kept kept={receipt.kept?.includes("now")} />
				{needs.length || receipt.drops?.some((drop) => drop.needsYou) ? (
					<div className={css.needs}>
						<h3>
							Needs you{" "}
							<span>
								({needs.length}
								{lostNeeds > 0 && ` · ${lostNeeds} not added`})
							</span>
						</h3>
						{needs.map((p) => (
							<PointItem key={p.id} point={p} kept={receipt.kept?.includes(p.id)} {...evidence} />
						))}
					</div>
				) : (
					<p className={css.hint}>No points marked Needs you in this Arc.</p>
				)}
				<div className={css.goal}>
					<b>Goal.</b> <ClaimText claim={receipt.goal} {...evidence} />
					<Kept kept={receipt.kept?.includes("goal")} />
				</div>
			</section>
			<section aria-label="Chapters">
				<div className={css.sectionHead}>
					<h2>
						Chapters <span>({receipt.chapters.length})</span>
					</h2>
					<div className={css.seg} aria-label="Timeline unit">
						{([1, 2] as const).map((u) => (
							<button
								key={u}
								className={unit === u ? css.on : ""}
								aria-pressed={unit === u}
								onClick={() => setUnit(u)}
							>
								{u === 1 ? "Tokens" : "$"}
							</button>
						))}
					</div>
					<button className={css.btn} onClick={() => setOpened(new Set(receipt.chapters.map((c) => c.n)))}>
						Expand all
					</button>
					<button className={css.btn} onClick={() => setOpened(new Set())}>
						Collapse all
					</button>
				</div>
				<ChapterTimeline
					chapters={receipt.chapters}
					series={snapshot.series}
					unit={unit}
					hover={hover}
					flash={flash}
					onHover={setHover}
					onOpen={openBand}
				/>
				<div>
					{[...receipt.chapters].reverse().map((c) => {
						const items = byChapter.get(c.n);
						return (
							<div
								key={c.n}
								className={`${css.chapter} ${hover === c.n ? css.hover : ""}`}
								data-arc-chapter={c.n}
								data-chapter={c.n}
								data-arc-place={`${prefix}-chapter-${c.n}`}
								onMouseEnter={() => setHover(c.n)}
								onMouseLeave={() => setHover(undefined)}
							>
								<button
									className={css.chapterRow}
									ref={(node) => {
										if (node) rows.current.set(c.n, node);
										else rows.current.delete(c.n);
									}}
									aria-expanded={opened.has(c.n)}
									aria-controls={`${prefix}-chapter-${c.n}`}
									onClick={() => toggle(c.n)}
									onFocus={() => setHover(c.n)}
									onBlur={() => setHover(undefined)}
								>
									<span className={css.n}>{c.n}</span>
									<span className={css.label}>
										{opened.has(c.n) ? "▾" : "▸"} {c.label}
									</span>
									<span className={css.span} title={`${fullTime(c.firstAt)} → ${fullTime(c.lastAt)}`}>
										{c.firstAt && c.lastAt ? time(c.firstAt) + " → " + time(c.lastAt) : "Time unavailable"}
									</span>
									<span className={css.tokens} title="Chapter tokens">
										{c.tokens === 0 && snapshot.unpriced.includes(c.n) ? "—" : tokens(c.tokens)}
									</span>
									<span className={css.cost} title="Chapter cost">
										{snapshot.unpriced.includes(c.n) ? "—" : money(c.cost)}
									</span>
								</button>
								{opened.has(c.n) && (
									<div className={css.chapterSummary} id={`${prefix}-chapter-${c.n}`}>
										<p>
											<ClaimText claim={c.summary.scope} {...evidence} />
										</p>
										<Bullets bullets={c.summary.bullets} {...evidence} />
										{items && (
											<button
												className={css.btn}
												onClick={() => {
													setScope(c.n);
													const first = items[0];
													if (first) setKind(first.kind);
													reveal(boards.current);
												}}
											>
												{items.length === 1 ? "Show its 1 key point" : `Show its ${items.length} key points`}
											</button>
										)}
									</div>
								)}
							</div>
						);
					})}
				</div>
			</section>
			<section ref={boards} tabIndex={-1} aria-label="Key points" data-arc-place="points">
				<div className={css.sectionHead}>
					<h2>
						Key points <span>({points.length})</span>
					</h2>
					<label className={css.meta}>
						Scope{" "}
						<select
							aria-label="Key point scope"
							value={scope}
							onChange={(e) => setScope(e.target.value === "all" ? "all" : Number(e.target.value))}
						>
							<option value="all">All chapters</option>
							{receipt.chapters.map((c) => (
								<option key={c.n} value={c.n}>
									Chapter {c.n}
								</option>
							))}
						</select>
					</label>
				</div>

				<div className={css.kindTabs + " " + css.seg} aria-label="Key point kind">
					{(Object.keys(KINDS) as Point["kind"][]).map((k) => (
						<button key={k} className={kind === k ? css.on : ""} aria-pressed={kind === k} onClick={() => setKind(k)}>
							{KINDS[k]} ({points.filter((p) => p.kind === k).length})
						</button>
					))}
				</div>
				<div
					data-arc-board={kind}
					className={css.board}
					style={{ "--arc-columns": STATES[kind].length } as CSSProperties}
				>
					{STATES[kind].map((state) => {
						const items = selected.filter((p) => p.state === state);
						return (
							<section className={css.column} key={state} aria-label={state}>
								<h3>
									{state} ({items.length})
								</h3>
								{items.length ? (
									items.map((p) => (
										<PointItem
											key={p.id}
											point={p}
											kept={receipt.kept?.includes(p.id)}
											chapter={scope === "all"}
											{...evidence}
										/>
									))
								) : (
									<p className={css.meta}>None</p>
								)}
							</section>
						);
					})}
				</div>
			</section>

			<details className={css.builds}>
				<summary>Build record · {receipt.model}</summary>
				<p>
					Snapshot revision {snapshot.revision} · source through #{snapshot.through} · {receipt.selector} · prompt{" "}
					{receipt.promptVersion}
				</p>
				{[...receipt.builds].reverse().map((b, i) => (
					<p key={i}>
						{fullTime(b.endedAt)} · {b.trigger} · {b.model} · {b.state} · {b.calls} {b.calls === 1 ? "call" : "calls"}{" "}
						· {b.usage.cost === null ? "cost unavailable" : money(b.usage.cost)}
						{b.newChapters?.length ? " · new chapters " + b.newChapters.join(", ") : ""}
						{b.possibleRepeatCost && " · possible repeat charge"}
						{b.error && " · " + b.error.code}
						{b.repairs.length > 0 && " · repairs: " + b.repairs.join("; ")}
					</p>
				))}
			</details>
		</>
	);
}
