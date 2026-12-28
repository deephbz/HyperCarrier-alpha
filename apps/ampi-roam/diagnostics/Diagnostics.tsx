// The Diagnostics pane: a verdict and what needs attention first, then facts, then details that open. Read-only; it
// shows the same report that agents read (report.ts) and judges nothing itself.
import { Tabs } from "@earendil-works/elanor-react";
import { checkValue, epochOf } from "@earendil-works/pi-roam/v1";
import { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { plugin, type RouteShape, useAction, useHeld, useMe } from "@earendil-works/pi-roam/v1/web";
import { TimeAgo } from "@earendil-works/pi-roam/v1/web/sessions";
import { type SidePartProps, useOpenConversation, useSessionSide } from "@earendil-works/pi-roam/v1/web/transcript";
import { AgentConversation } from "@earendil-works/pi-roam/v1/sessions";
import { type ReactNode, useEffect, useState } from "react";
import { ampiPlugin } from "../plugin.ts";
import { LIMIT, RetryControl, RetrySwitch } from "../retry/contract.ts";
import side from "../side/side.module.css";
import { type Agent, type Compaction, type CompactionReport, Diagnostics, type Problem, type Report, type RetryReport, type Row, type Summary, type TeamReport, type Verdict } from "./contract.ts";
import css from "./diagnostics.module.css";
import { because, lasted, size } from "./verdict.ts";

const TABS = { compaction: "Compaction", team: "Team" } as const;
export type Spot = { readonly tab: keyof typeof TABS; readonly conversation?: ConversationKey };
export const DiagnosticsPane = plugin(ampiPlugin.name).sidePart<Spot>("diagnostics");
/** `~side/hc.ampi.diagnostics[/<tab>[/<conversation>]]` */
export const diagnosticsRoute: RouteShape<Spot> = {
	parse: ([tab, conversation, ...rest]) => {
		if (tab === undefined) return { value: { tab: "compaction" }, inner: [] };
		if (rest.length > 0 || !Object.hasOwn(TABS, tab)) return undefined;
		if (conversation === undefined) return { value: { tab: tab as Spot["tab"] }, inner: [] };
		return checkValue(ConversationKey, conversation) === undefined
			? { value: { tab: tab as Spot["tab"], conversation: conversation as ConversationKey }, inner: [] } : undefined;
	},
	format: ({ tab, conversation }) => (conversation !== undefined ? [tab, conversation] : tab === "compaction" ? [] : [tab]),
};

/** Opens the pane from a place that shows only the current state. Nothing outside a session's own view. */
export function DiagnosticsLink({ spot, children }: { spot: Spot; children: ReactNode }) {
	const area = useSessionSide();
	return area ? <button type="button" className={css.link} data-diagnostics-open={spot.tab} onClick={() => area.open(DiagnosticsPane, spot)}>{children}</button> : null;
}

type Read = { summary: (compaction: Compaction) => Promise<Summary | undefined>; older: (before: number) => Promise<Report | undefined> };

export function DiagnosticsSide({ session, conversation: bound, route }: SidePartProps<Spot>) {
	const { tab } = route.value;
	const conversation = route.value.conversation ?? bound;
	const hold = useHeld(Diagnostics, { session }, ["revision"]);
	const held = hold.kind === "ready" ? hold.held : undefined;
	const read = held?.can.read;
	const revision = held?.data.revision;
	const { overlap } = useAction(held);
	const [shown, show] = useState<{ of: string; report?: Report }>();
	const of = `${session} ${conversation}`;
	useEffect(() => {
		if (!read) return;
		let gone = false;
		void overlap((ctx) => read.report({ conversation }, ctx)).then((reply) => {
			// A failed refresh keeps the last report, whose time is shown.
			if (!gone) show((last) => (reply.kind === "done" ? { of, report: reply.value } : last?.of === of ? last : { of }));
		});
		return () => { gone = true; };
	}, [read, revision, conversation, of, overlap]);
	const report = shown?.of === of ? shown.report : undefined;
	const calls: Read = {
		summary: async ({ id }) => {
			const reply = read && await overlap((ctx) => read.summary({ conversation, id }, ctx));
			return reply?.kind === "done" ? reply.value : undefined;
		},
		older: async (before) => {
			const reply = read && await overlap((ctx) => read.report({ conversation, before }, ctx));
			return reply?.kind === "done" ? reply.value : undefined;
		},
	};
	const pick = (key: ConversationKey) => route.go({ tab: "compaction", conversation: key });
	return (
		<section className={`${side.side} ${css.pane}`} data-ampi-side="diagnostics" aria-label="Diagnostics">
			{report?.retry && <Retry retry={report.retry} session={session} main={report.main} />}
			<Tabs.Root value={tab} onValueChange={(next) => route.go({ ...route.value, tab: next as Spot["tab"] })}>
				<Tabs.List aria-label="Diagnostics">
					{Object.entries(TABS).map(([key, title]) => {
						const part = report?.[key as Spot["tab"]];
						return (
							<Tabs.Tab key={key} value={key} data-diagnostics-tab={key}>
								{title}{part?.verdict.state === "attention" && <span className={css.count} aria-label="needs attention">{part.problems.length}</span>}
							</Tabs.Tab>
						);
					})}
					<Tabs.Indicator />
				</Tabs.List>
			</Tabs.Root>
			{!report ? <p role="status">{hold.kind === "loading" || (read && !shown) ? "Reading the session…" : "Diagnostics are not available for this session."}</p>
				: tab === "team" ? (report.team ? <Team team={report.team} at={report.at} pick={pick} /> : <p role="status">The team could not be read.</p>)
				: report.compaction ? <CompactionTab key={of} report={report.compaction} main={report.main} agents={report.team?.agents ?? []} pick={pick} read={calls} />
				: <p role="status">This conversation could not be read.</p>}
			<RetryToggle />
		</section>
	);
}

/** The main agent failed and goes on by itself, or gave up. Stop is Pi Roam's own, which it offers only while an agent works. */
function Retry({ retry, session, main }: { retry: RetryReport; session: SidePartProps<Spot>["session"]; main: ConversationKey }) {
	const hold = useHeld(AgentConversation, { session, conversation: main }, []);
	const held = hold.kind === "ready" ? hold.held : undefined;
	const action = useAction(held);
	const stop = held?.can.stop;
	return (
		<div className={css.verdict} data-state={retry.state === "waiting" ? "unknown" : "attention"} data-diagnostics-retry={retry.state} role="status">
			<p>{retry.text}</p>
			{retry.state === "waiting" && stop && (
				<button type="button" className={css.link} disabled={action.pending} onClick={() => action.run((ctx) => stop.abort(ctx))}>Stop trying</button>
			)}
		</div>
	);
}
/** For every session of this Pi, so only its owner sees it. */
function RetryToggle() {
	const me = useMe();
	const owner = me?.kind === "person" && me.owner;
	const state = useHeld(RetrySwitch, owner ? {} : undefined, ["on"]);
	const control = useHeld(RetryControl, owner ? {} : undefined, []);
	const held = control.kind === "ready" ? control.held : undefined;
	const action = useAction(held);
	const on = state.kind === "ready" ? state.held.data.on : undefined;
	if (!held || on === undefined) return null;
	return (
		<label className={css.toggle}>
			<input type="checkbox" checked={on} disabled={action.pending} onChange={({ currentTarget: { checked } }) => action.run((ctx) => held.plain.turn({ on: checked }, ctx))} />
			<span>In every session, the main agent goes on by itself when a request to the model provider timed out, lost its connection or met an error on their side: after 2, 5 and 15 minutes, then every 15, at most {LIMIT} times.</span>
		</label>
	);
}

function Head({ verdict, problems }: { verdict: Verdict; problems: readonly Problem[] }) {
	// What is wrong with a row stands at the row, below.
	const rows = problems.filter(({ row }) => row !== undefined).length;
	const whole = problems.filter(({ row }) => row === undefined);
	const title = { ok: "Working", attention: "Needs attention", unused: "Not used yet", unknown: "Unknown" }[verdict.state];
	return (
		<div className={css.verdict} data-state={verdict.state} data-diagnostics-verdict="">
			<strong>{title}</strong>
			{problems.length > 0
				? <ul>
					{whole.map(({ code, text }, at) => <li key={`${code}${at}`} data-problem={code}>{text}</li>)}
					{rows > 0 && <li>{rows === 1 ? "One piece of work is stuck." : `${rows} pieces of work are stuck.`} The reason is with each one below.</li>}
				</ul>
				: <p>{verdict.text.replace(/^Working\. ?/, "")}</p>}
		</div>
	);
}

/** Content that is made only when opened, so a long list costs its titles. */
function Fold({ title, end, children }: { title: ReactNode; end?: ReactNode; children: () => ReactNode }) {
	const [open, toggle] = useState(false);
	return (
		<details className={css.fold} onToggle={(event) => toggle(event.currentTarget.open)}>
			<summary><span className={css.title}>{title}</span>{end && <span className={css.end}>{end}</span>}</summary>
			{open && <div className={css.inside}>{children()}</div>}
		</details>
	);
}
function Facts({ rows }: { rows: readonly (readonly [string, ReactNode | undefined])[] }) {
	return <dl className={css.facts}>{rows.flatMap(([label, value]) => (value === undefined ? [] : [<dt key={label}>{label}</dt>, <dd key={`${label}:`}>{value}</dd>]))}</dl>;
}
const money = (cost: number) => (cost >= 1 ? `$${cost.toFixed(2)}` : `$${cost.toPrecision(2)}`);

function CompactionTab({ report, main, agents, pick, read }: { report: CompactionReport; main: ConversationKey; agents: readonly Agent[]; pick: (key: ConversationKey) => void; read: Read }) {
	const { now, history, verdict, problems } = report;
	const [older, add] = useState<{ rows: readonly Compaction[]; before?: number | undefined }>();
	const known = new Set(history.map(({ id }) => id));
	const rows = [...history, ...(older?.rows.filter(({ id }) => !known.has(id)) ?? [])];
	const before = older ? older.before : report.before;
	const full = now.limit ?? now.startsAt;
	const share = (n: number) => `${Math.min(100, (100 * n) / full!)}%`;
	return (
		<>
			{(agents.length > 0 || report.conversation !== main) && (
				<label className={side.switch}>
					<span>Agent</span>
					<select value={report.conversation} onChange={(event) => pick(event.currentTarget.value as ConversationKey)} data-diagnostics-agent="">
						{!agents.some(({ conversation }) => conversation === report.conversation) && <option value={report.conversation}>{report.name}</option>}
						{report.conversation !== main && <option value={main}>main</option>}
						{agents.map(({ name, conversation }) => <option key={conversation} value={conversation}>{name}</option>)}
					</select>
				</label>
			)}
			<Head verdict={verdict} problems={problems} />
			{now.used !== undefined && full !== undefined && (
				<div className={css.meter} role="img" aria-label={`Context ${size(now.used)} of ${size(full)}${now.startsAt === undefined ? "" : `, compaction starts at ${size(now.startsAt)}`}`}>
					<span className={css.track}>
						<span className={css.fill} style={{ inlineSize: share(now.used) }} />
						{now.startsAt !== undefined && <span className={css.mark} style={{ insetInlineStart: share(now.startsAt) }} />}
					</span>
				</div>
			)}
			<Facts rows={[
				["Context now", now.used === undefined ? "unknown" : `about ${size(now.used)} tokens`],
				["Compaction starts at", now.startsAt === undefined ? (now.enabled === false ? "off" : "unknown") : size(now.startsAt)],
				["Budget", now.budget && `${size(now.budget.working)}, compact at ${now.budget.percent}% · ${now.budget.from}`],
				["The agent waits at", now.limit === undefined ? undefined : size(now.limit)],
				["Model", now.model],
			]} />
			<h3>History</h3>
			{rows.length === 0 && <p className={side.note}>No compaction yet.</p>}
			{rows.map((one) => <Past key={one.id} one={one} read={read} />)}
			{before !== undefined && (
				<button type="button" className={css.link} onClick={async () => {
					const next = (await read.older(before))?.compaction;
					if (next) add({ rows: [...(older?.rows ?? []), ...next.history], before: next.before });
				}}>Show older</button>
			)}
		</>
	);
}

const RESULTS = { running: "Running", placed: "Done", queued: "Done, waits for the agent's next step", unused: "Written too late to use", failed: "Failed", stopped: "Stopped" } as const;
const WHY = { threshold: "The context reached the start size", manual: "Someone asked for it", overflow: "The model refused a request as too long" } as const;
const WRITERS = { model: "This agent's own model", "pi-roam": "Pi Roam's summarizer", unknown: "unknown" } as const;
function Past({ one, read }: { one: Compaction; read: Read }) {
	const { result, before, after, startedAt, endedAt, cached, cost } = one;
	return (
		<Fold
			title={<span data-result={result}>{result === "placed" && before !== undefined && after !== undefined ? `${size(before)} → ${size(after)}` : RESULTS[result]}</span>}
			end={startedAt === undefined ? "time unknown" : <TimeAgo at={epochOf(startedAt)} />}
		>
			{() => (
				<>
					<Facts rows={[
						["Result", result === "placed" ? undefined : `${RESULTS[result]}${because(one.reason)}`],
						["Why", WHY[one.why]],
						["Took", startedAt !== undefined && endedAt !== undefined ? `${Math.max(1, Math.round((endedAt - startedAt) / 1000))} s${one.agentWaited ? ", and the agent waited" : ", in the background"}` : undefined],
						["Written by", result === "placed" || result === "queued" ? WRITERS[one.writer] : undefined],
						["Cost", cost === undefined ? (result === "placed" ? "unknown" : undefined) : `${money(cost)}${cached === undefined ? "" : `, ${Math.round(100 * cached)}% read from cache`}`],
					]} />
					{result === "placed" && <SummaryText load={() => read.summary(one)} />}
				</>
			)}
		</Fold>
	);
}
function SummaryText({ load }: { load: () => Promise<Summary | undefined> }) {
	const [state, set] = useState<"closed" | "loading" | { text: string }>("closed");
	if (state === "closed") return <button type="button" className={css.link} onClick={async () => {
		set("loading");
		const found = await load();
		set({ text: found?.text === undefined ? "The summary could not be read." : `${found.text}${found.clipped ? "\n… (cut here)" : ""}` });
	}}>Read the summary</button>;
	return state === "loading" ? <p role="status">Reading…</p> : <pre className={css.summary}>{state.text}</pre>;
}

const RUNS = { working: "Working", idle: "Idle", failed: "Failed", stopped: "Stopped" } as const;
const STATES = { open: "Open", doing: "Doing", blocked: "Blocked", done: "Done", failed: "Failed" } as const;
function Team({ team, at, pick }: { team: TeamReport; at: number; pick: (key: ConversationKey) => void }) {
	const { agents, rows, status, verdict, problems, leftOut } = team;
	const open = rows.filter(({ state }) => state !== "done" && state !== "failed");
	const ended = rows.filter((row) => !open.includes(row));
	const next = status?.nextAt === undefined ? undefined : status.nextAt - at;
	return (
		<>
			<Head verdict={verdict} problems={problems} />
			{open.length > 0 && <><h3>Unfinished work</h3>{open.map((row) => <Work key={`${row.swarm} ${row.key}`} row={row} />)}</>}
			{ended.length > 0 && <Fold title={`Finished work · ${ended.length}`}>{() => ended.map((row) => <Work key={`${row.swarm} ${row.key}`} row={row} />)}</Fold>}
			{agents.length > 0 && <Fold title={`Agents · ${agents.length}`}>{() => agents.map((agent) => <Member key={agent.conversation} agent={agent} pick={pick} />)}</Fold>}
			{status && open.length > 0 && (
				<p className={side.note}>
					{team.main === "stopped" ? "The main agent was stopped. It gets no team status until it runs again."
						: status.paused ? "The main agent paused its team status until it next changes the work."
						: `The main agent gets the team's status every ${status.everyMinutes < 1 ? "minute or less" : `${Math.round(status.everyMinutes)} min`}${next === undefined ? "" : next < 60_000 ? "; the next is due now" : `; the next in ${lasted(next)}`}.`}
				</p>
			)}
			{leftOut !== undefined && <p className={side.note}>{leftOut} more are not shown.</p>}
		</>
	);
}
function Work({ row }: { row: Row }) {
	return (
		<Fold
			title={<><bdi>{row.swarm.replace(/\/$/, "")} · {row.key}</bdi>{row.stuck && <span className={css.stuck}>{row.stuck}</span>}</>}
			end={<span data-row={row.state}>{STATES[row.state]}</span>}
		>
			{() => (
				<Facts rows={[
					["Goal", row.goal], ["Owner", row.owner ?? "nobody"], ["Waits for", row.waitsFor.length > 0 ? row.waitsFor.join(", ") : undefined],
					["Note", row.note || undefined], ["Changed", <>by {row.updatedBy}, <TimeAgo at={epochOf(row.updatedAt)} /></>],
				]} />
			)}
		</Fold>
	);
}
function Member({ agent, pick }: { agent: Agent; pick: (key: ConversationKey) => void }) {
	const open = useOpenConversation();
	return (
		<Fold title={<bdi>{agent.name}</bdi>} end={<span data-run={agent.run}>{RUNS[agent.run]}{because(agent.reason)}</span>}>
			{() => (
				<>
					<Facts rows={[
						["Last active", agent.lastAt === undefined ? "unknown" : <TimeAgo at={epochOf(agent.lastAt)} />],
						["Context", agent.used === undefined ? "unknown" : `${size(agent.used)} at its last request`],
						["Unread", agent.unread === undefined ? undefined : `${agent.unread} ${agent.unread === 1 ? "message" : "messages"}, read at its next step`],
						["Task ledger", agent.ledger ? undefined : "its tools leave the task ledger out"],
					]} />
					<p className={css.actions}>
						{open && <button type="button" className={css.link} onClick={() => open(agent.conversation)}>Open conversation</button>}
						<button type="button" className={css.link} onClick={() => pick(agent.conversation)}>Its compactions</button>
					</p>
				</>
			)}
		</Fold>
	);
}
