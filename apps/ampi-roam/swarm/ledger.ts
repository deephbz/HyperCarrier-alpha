// The ledger's rules, free of the runtime (their reasons: README.md): which swarm a name is in, what a write changes,
// and whom it concerns.
import { type Change, CLIP, type Refused, type RowView, type State } from "./contract.ts";

/** An agent at the time it acted. A name can be used again after an archive, so only `conversation` identifies it. */
export type Party = { conversation: string; name: string };
/** A live agent that may own rows of a swarm; `ledger`: its tools include the ledger's. */
export type Member = Party & { ledger: boolean };
export type Row = {
	goal: string; owner: Party | null; state: State; note: string; needs: string[]; version: number;
	createdBy: Party; updatedBy: Party; updatedAt: number;
	/** Changed by a subagent, and no status has shown main this change yet. */
	untold?: true;
};
export type Rows = { [key: string]: Row };
export const MAIN = "main";
/** A swarm's rows; none for a name that only every object knows, such as `constructor`. */
export const rowsOf = (swarms: { [swarm: string]: Rows }, swarm: string): Rows => (Object.hasOwn(swarms, swarm) ? swarms[swarm] : {});

/** `audit/api` is in `audit/`; `docs` is alone in `docs`. The slash keeps the two apart. */
export function swarmOf(name: string): string {
	const slash = name.indexOf("/");
	return slash < 1 ? name : name.slice(0, slash + 1);
}

/** The swarm main means: an exact id that exists, else a prefix written without its slash. */
export function resolveSwarm(given: string, exists: (id: string) => boolean): string {
	const id = swarmOf(given);
	return exists(id) || id.endsWith("/") ? id : `${id}/`;
}

export const finished = (state: State) => state === "done" || state === "failed";
export const refuse = (code: Refused["code"], reason: string): Refused => ({ status: "refused", code, reason });
/** The needs of a row that are not done yet. */
export const waitsFor = (rows: Rows, row: Row) => row.needs.filter((key) => rows[key].state !== "done");

/** A row as the agent `reader` (its conversation) reads it, its goal and its note at most `max` characters each. */
export function view(rows: Rows, key: string, reader: string, max = Infinity): RowView {
	const cut = (text: string) => (text.length > max ? `${text.slice(0, max)}… [clipped]` : text);
	const row = rows[key];
	const waits = waitsFor(rows, row);
	const clipped = row.goal.length > max || row.note.length > max;
	return {
		key, version: row.version, goal: cut(row.goal), owner: row.owner?.name ?? null, yours: row.owner?.conversation === reader, state: row.state,
		note: cut(row.note), needs: [...row.needs], ...(waits.length > 0 ? { waitsFor: waits } : {}),
		createdBy: row.createdBy.name, updatedBy: row.updatedBy.name, updatedAt: row.updatedAt,
		...(clipped ? { clipped: true as const } : {}),
	};
}

export type Plan = {
	status: "ok";
	/** The swarm's rows after the write. */
	rows: Rows;
	/** Conversations to tell, with the rows that concern each. */
	tell: Map<string, string[]>;
	/** Unfinished rows whose needs are all done because of this write. */
	ready: string[];
};

/** A key on a circle of needs, if there is one. Without recursion: a chain of needs can be as long as the ledger. */
function circle(rows: Rows): string | undefined {
	const left = new Map(Object.entries(rows).map(([key, { needs }]) => [key, needs.length]));
	const neededBy = new Map<string, string[]>();
	for (const [key, { needs }] of Object.entries(rows)) for (const need of needs) {
		const others = neededBy.get(need);
		if (others) others.push(key);
		else neededBy.set(need, [key]);
	}
	const clear = [...left].flatMap(([key, count]) => (count === 0 ? [key] : []));
	for (const key of clear) {
		left.delete(key);
		for (const next of neededBy.get(key) ?? []) {
			const count = left.get(next)! - 1;
			left.set(next, count);
			if (count === 0) clear.push(next);
		}
	}
	// What is left is on a circle or needs one: following its needs ends up on it.
	const seen = new Set<string>();
	let key: string | undefined = left.keys().next().value;
	while (key !== undefined && !seen.has(key)) {
		seen.add(key);
		key = rows[key].needs.find((need) => left.has(need));
	}
	return key;
}

/** Checks every change against `old` and leaves it as it is: all are accepted, or the first refusal is. */
export function plan(
	old: Rows, changes: readonly Change[], writer: Party, main: Party, members: readonly Member[], now: number,
): Plan | Refused {
	const rows: Rows = { ...old };
	const by = { conversation: writer.conversation, name: writer.name };
	const seen = new Set<string>();
	for (const change of changes) {
		const { key } = change;
		if (seen.has(key)) return refuse("schema", `${key} is in this write twice`);
		seen.add(key);
		const before = Object.hasOwn(old, key) ? old[key] : undefined;
		if (change.version !== before?.version) {
			if (before === undefined) return refuse("version", `${key} does not exist; leave version out to add it`);
			const why = change.version === undefined ? "it already exists" : "it changed since you read it";
			return { ...refuse("version", `${key} is at version ${before.version}; ${why}. Look at row before you write again`), row: view(old, key, writer.conversation, CLIP) };
		}
		if (change.remove) {
			if (before === undefined) return refuse("version", `${key} does not exist`);
			delete rows[key];
			continue;
		}
		const goal = change.goal ?? before?.goal;
		if (goal === undefined) return refuse("schema", `${key} is new and needs a goal`);
		const state = change.state ?? before?.state ?? "open";
		let owner = before?.owner ?? null;
		if (change.owner === null) owner = null;
		else if (change.owner !== undefined) {
			const member = members.find(({ name }) => name === change.owner);
			if (member === undefined) return refuse("owner", `no live subagent named ${change.owner} in this swarm. Members: ${members.map(({ name }) => name).join(", ")}`);
			if (!member.ledger) return refuse("owner", `${change.owner} has no task ledger tools; main adds hc__ampi__swarm to its tools with pi__subagents__tools__update`);
			owner = { conversation: member.conversation, name: member.name };
		} else if (owner === null && state === "doing") owner = by; // Taking up a free row makes it the writer's.
		rows[key] = {
			goal, owner, state, note: change.note ?? before?.note ?? "", needs: [...new Set(change.needs ?? before?.needs ?? [])],
			version: (before?.version ?? 0) + 1, createdBy: before?.createdBy ?? by, updatedBy: by, updatedAt: now,
			...(by.conversation === main.conversation ? {} : { untold: true as const }),
		};
	}
	for (const [key, { needs }] of Object.entries(rows))
		for (const need of needs)
			if (!Object.hasOwn(rows, need)) return refuse("schema", `${key} needs ${need}, which does not exist`);
	const loop = circle(rows);
	if (loop !== undefined) return refuse("schema", `${loop} would need itself through its needs`);

	const tell = new Map<string, string[]>();
	const ready: string[] = [];
	const concern = (party: Party | null | undefined, key: string) => {
		if (!party || !members.some(({ conversation }) => conversation === party.conversation)) return;
		const keys = tell.get(party.conversation) ?? [];
		if (!keys.includes(key)) tell.set(party.conversation, [...keys, key]);
	};
	for (const key of new Set([...Object.keys(old), ...Object.keys(rows)])) {
		const before = Object.hasOwn(old, key) ? old[key] : undefined;
		const after = Object.hasOwn(rows, key) ? rows[key] : undefined;
		const waited = before !== undefined && waitsFor(old, before).length > 0;
		const waits = after !== undefined && waitsFor(rows, after).length > 0;
		if (after !== undefined && before !== undefined && waited !== waits && !finished(after.state)) {
			if (!waits) ready.push(key);
			// Its owner hears of this whoever caused it: the writer may own the next row too.
			concern(after.owner, key);
		}
		if (!seen.has(key)) continue;
		const others = (party: Party | null | undefined) => (party?.conversation === by.conversation ? undefined : party);
		// Whoever loses the row, and its owner; a row that nobody can start yet is told once it is ready.
		if (before?.owner?.conversation !== after?.owner?.conversation) concern(others(before?.owner), key);
		if (!(waits && after!.state === "open")) concern(others((after ?? before)!.owner), key);
		// What it said may not have reached whoever asked.
		if (after === undefined) concern(others(before!.createdBy), key);
		if (after === undefined || after.state === before?.state) continue;
		// Whoever asked hears when it stops. Main asked for most rows, and hears of finished ones in its status.
		if ((after.state === "blocked" || finished(after.state)) && after.createdBy.name !== MAIN) concern(others(after.createdBy), key);
		if (after.state === "blocked" || after.state === "failed") concern(others(main), key);
	}
	return { status: "ok", rows, tell, ready };
}
