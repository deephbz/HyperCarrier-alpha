// What is wrong now, from the facts alone. Free of the runtime, so agent and person read the same judgement and a test
// can try any state. Waits shorter than the grace period are normal and are not reported.
import { type Agent, type CompactionReport, LIMITS, type Problem, type Row, type TeamReport, type Verdict } from "./contract.ts";

const FAILURES: Record<string, string> = {
	model_error: "the model's request failed", no_model: "no model is available", restart_limit: "Pi Roam restarted too often while it ran",
	turn_limit: "it reached its turn limit", interrupted: "it was interrupted", faulted: "its task failed", orphaned: "its task could not run",
};
export const because = (reason: string | undefined) => (reason === undefined ? "" : `: ${FAILURES[reason] ?? reason}`);
export function size(n: number): string {
	return n < 1000 ? String(n) : n < 999_500 ? `${Math.round(n / 1000)}K` : `${(n / 1_000_000).toFixed(1)}M`;
}
export function lasted(ms: number): string {
	const minutes = Math.round(ms / 60_000);
	return minutes < 60 ? `${minutes} min` : minutes < 2880 ? `${Math.round(minutes / 60)} h` : `${Math.round(minutes / 1440)} days`;
}
const judged = (problems: Problem[], otherwise: Verdict): { verdict: Verdict; problems: Problem[] } =>
	({ problems, verdict: problems.length > 0 ? { state: "attention", text: problems[0]!.text } : otherwise });

export type CompactionFacts = Omit<CompactionReport, "verdict" | "problems"> & { failure?: { reason?: string } | undefined; misfit?: boolean };
export function judgeCompaction({ now, history, failure, misfit }: CompactionFacts) {
	const problems: Problem[] = [];
	if (failure) problems.push({
		code: "failed",
		text: `The last compaction failed${because(failure.reason)}. Compaction in the background is paused. Run Compact context to resume it.`,
	});
	if (now.budget?.applied === false) problems.push({
		code: "budget",
		text: misfit
			? `The saved budget of ${size(now.budget.working)} does not fit ${now.model ?? "this model"}, so Pi Roam's own setting applies.`
			: `The saved budget of ${size(now.budget.working)} is not in force. Open Auto Compact to see why.`,
	});
	const { used, startsAt } = now;
	const next = startsAt === undefined ? "" : used !== undefined && used >= startsAt ? " The next one starts with the next request." : ` The next one starts at ${size(startsAt)}.`;
	const last = history.find(({ result }) => result === "placed");
	const text = history[0]?.result === "running" ? "Compacting now."
		: now.enabled === false ? "Automatic compaction is off."
		: last === undefined ? `No compaction yet.${next}`
		: last.before !== undefined && last.after !== undefined ? `Working. The last one took the context from ${size(last.before)} to ${size(last.after)}.${next}`
		: `Working.${next}`;
	return judged(problems, { state: last === undefined && history[0]?.result !== "running" ? (now.enabled === undefined ? "unknown" : "unused") : "ok", text });
}

export function retryText({ tries, limit, all, nextAt }: { tries: number; limit: number; all: number; nextAt?: number | undefined }, at: number): string {
	const failed = "The last request to the model provider failed";
	if (nextAt === undefined) return `${failed}. The main agent does not go on by itself${all === 0 ? "" : ` any more, after ${all} attempt${all === 1 ? "" : "s"}`}. Write to it to go on.`;
	const left = nextAt - at;
	return `${failed}. The main agent goes on by itself ${left < 60_000 ? "in a minute" : `in about ${lasted(left)}`} (attempt ${tries + 1} of ${limit}).`;
}

export type Wait = { from: string; to: string; since: number };
export type TeamFacts = {
	at: number; main: TeamReport["main"]; mainLastAt?: number | undefined; agents: readonly Agent[]; rows: readonly Row[];
	/** Unfinished rows whose owner is no longer an agent of the session. */
	gone: ReadonlySet<Row>;
	/** Which agent's script waits for which agent's answer. */
	waits: readonly Wait[];
	paused: boolean;
	/** Main failed and goes on by itself soon. */
	retrying?: boolean;
};
/** The circles among who waits for whom; no agent in two of them. */
function circles(waits: readonly Wait[]): string[][] {
	const found: string[][] = [];
	let left = [...waits];
	for (;;) {
		// Whoever waits for an agent that waits for nobody goes on in the end.
		for (let before = -1; before !== left.length; ) {
			before = left.length;
			left = left.filter(({ to }) => left.some(({ from }) => from === to));
		}
		if (left.length === 0) return found;
		const path: string[] = [];
		let who = left[0]!.from;
		while (!path.includes(who)) {
			path.push(who);
			who = left.find(({ from }) => from === who)!.to;
		}
		const circle = path.slice(path.indexOf(who));
		found.push(circle);
		left = left.filter(({ from, to }) => !circle.includes(from) && !circle.includes(to));
	}
}

export function judgeTeam({ at, main, mainLastAt, agents, rows, gone, waits, paused, retrying }: TeamFacts) {
	const problems: Problem[] = [];
	const open = rows.filter(({ state }) => state !== "done" && state !== "failed");
	const quiet = (...since: (number | undefined)[]) => at - Math.max(0, ...since.map((one) => one ?? 0));
	/** Whether anyone of a swarm works, or anyone at all. */
	const busy = (swarm?: string) => agents.some((one) => one.run === "working" && (swarm === undefined || one.swarm === swarm));
	const name = ({ swarm, key }: Row) => `${swarm.replace(/\/$/, "")} · ${key}`;
	const stuck = (row: Row, code: string, text: string) => {
		row.stuck = text;
		problems.push({ code, text: `${name(row)}: ${text}`, row: `${row.swarm} ${row.key}`, ...(row.owner ? { agent: row.owner } : {}) });
	};
	for (const row of open) {
		const needs = row.waitsFor.map((key) => rows.find((one) => one.swarm === row.swarm && one.key === key));
		const dead = needs.find((need) => need && (need.state === "failed" || need.state === "blocked") && quiet(need.updatedAt) > LIMITS.graceMs);
		const owner = agents.find((one) => one.name === row.owner);
		const working = row.owner === "main" ? main === "working" : owner?.run === "working";
		const age = quiet(row.updatedAt, row.owner === "main" ? mainLastAt : owner?.lastAt, ...needs.map((need) => need?.updatedAt));
		if (gone.has(row)) stuck(row, "owner-gone", `its owner ${row.owner ?? ""} is archived. Give it a new owner.`);
		else if (dead) stuck(row, "waits-for-dead", `waits for ${dead.key}, which is ${dead.state}. Nothing starts it until that changes.`);
		else if (row.owner && owner && !owner.ledger) stuck(row, "no-ledger", `its owner ${row.owner} has no task ledger tools and cannot see it.`);
		else if (row.state === "blocked" || row.waitsFor.length > 0 || working || age <= LIMITS.graceMs) continue;
		// A free row waits its turn while its swarm works, and main's own while anyone does.
		else if (row.owner ? row.owner === "main" && busy() : busy(row.swarm)) continue;
		else if (!row.owner) stuck(row, "no-owner", `is ready and has no owner, for ${lasted(age)}.`);
		else if (owner?.run === "failed") stuck(row, "owner-failed", `its owner ${row.owner} failed${because(owner.reason)}. Message the agent to start it again.`);
		else if (owner?.run === "stopped") stuck(row, "owner-stopped", `its owner ${row.owner} was stopped. Message the agent to start it again.`);
		else stuck(row, row.state === "doing" ? "not-moving" : "not-started",
			`${row.state === "doing" ? "is marked doing" : "is ready"}, but ${row.owner} has not worked for ${lasted(age)}.`);
	}
	for (const { name, run, reason, lastAt } of agents)
		if (run === "failed" && quiet(lastAt) > LIMITS.graceMs && !problems.some(({ code, agent }) => code === "owner-failed" && agent === name))
			problems.push({ code: "agent-failed", text: `${name} failed${because(reason)}. Message the agent to start it again, or archive it if another one did its work.`, agent: name });
	// A working agent reads its messages when its step ends. One that is not working has them from before it ended.
	for (const { name, run, unread, lastAt } of agents)
		if (unread && run !== "working" && quiet(lastAt) > LIMITS.graceMs && !problems.some(({ agent }) => agent === name))
			problems.push({ code: "unread", text: `${name} is not working and has not read ${unread === 1 ? "a message" : `${unread} messages`}. Message the agent to start it again.`, agent: name });
	for (const circle of circles(waits.filter(({ since }) => at - since > LIMITS.graceMs)))
		problems.push({
			code: "deadlock", agent: circle[0]!,
			text: `${circle.slice(0, -1).join(", ")} and ${circle.at(-1)} wait for ${circle.length === 2 ? "each other" : "one another in a circle"}, and none can go on. Stop one of them, then send it a message.`,
		});
	const working = agents.filter(({ run }) => run === "working").length;
	const rest = quiet(mainLastAt, ...agents.map(({ lastAt }) => lastAt), ...rows.map(({ updatedAt }) => updatedAt));
	// First, because it explains the others.
	if (open.length > 0 && working === 0 && !retrying && main !== "working" && main !== undefined && rest > LIMITS.graceMs)
		problems.unshift({
			code: "at-rest",
			text: `${open.length} unfinished ${open.length === 1 ? "row" : "rows"}, and no agent has worked for ${lasted(rest)}. ${main === "stopped"
				? "The main agent was stopped, so the task ledger does not start it. Write to it to go on."
				: paused ? "The main agent paused its team status. Write to it to go on." : "Write to the main agent to go on."}`,
		});
	const blocked = open.filter(({ state }) => state === "blocked").length;
	const parts = [`${working} of ${agents.length} agents working`];
	for (const run of ["failed", "stopped"] as const) {
		const count = agents.filter((one) => one.run === run).length;
		if (count > 0) parts.push(`${count} ${run}`);
	}
	if (rows.length > 0) parts.push(`${rows.length - open.length} of ${rows.length} rows finished`);
	if (blocked > 0) parts.push(`${blocked} blocked`);
	return judged(problems, agents.length + rows.length === 0
		? { state: "unused", text: "This session has no subagents." } : { state: main === undefined ? "unknown" : "ok", text: `${parts.join(", ")}.` });
}
