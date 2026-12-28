// A change of the facts by an agent, as a step over them: all of it or nothing. The chief changes everything; a Keeper
// the plants of its own Fields. Saying the same again changes nothing.
import type { Area, Change, Dump, Entry, Item, Lane, Log, Meta, Poured, Rule, Slot, Source, Taken, Traces } from "../contract.ts";
import { entryProblems, isDay, isId, sentence } from "./entries.ts";
import { type Records, Refused, same, Step } from "./step.ts";
import { known, longest, secret } from "./words.ts";

/** Who changes: the chief, a Keeper of `areas`, or the person (an undo). */
export type By = { readonly chief: boolean; readonly lanes: readonly string[] };
export type Outcome = { readonly facts: Step; readonly hand: Step; /** Keys of facts it touched, for an undo. */ readonly keys: readonly string[]; readonly rev: number };
export type Now = { /** ISO, UTC. */ readonly at: string; /** The day where the server stands. */ readonly day: string };

const PAST = 12, DUMPS = 20, LOGS = 200, STORIES = 200, DAYS = 800;
const STATES = { go: "in progress", oth: "waiting for others", stop: "resting", idea: "an idea, or not clear" } as const;
const NAMES: Record<string, string> = { line: "now", area: "Field", kind: "kind", state: "state", title: "name", purpose: "what for", last: "last", due: "day", next: "next", source: "source", doubt: "doubt", words: "words", raises: "first", read_to: "read to", gap: "not read", scope: "about", name: "name", row: "row", col: "column", by: "by", date: "day", theme: "theme", links: "links" };
/** What a plant remembers having said. */
const REMEMBERED = ["title", "purpose", "next", "state", "due", "doubt", "area"];
const TEXTS: Record<string, number> = { name: 80, title: 200, line: 500, purpose: 1_000, next: 2_000, doubt: 1_000, source: 1_000, words: 4_000, read_to: 100, gap: 1_000 };
const FIELDS = {
	area: ["name", "row", "col", "line"],
	item: ["area", "kind", "state", "title", "purpose", "last", "due", "next", "source", "doubt", "theme", "links"],
	rule: ["date", "scope", "by", "words", "raises"],
	source: ["name", "read_to", "gap"],
	lane: ["name", "area", "lead"],
} as const;
type Kind = keyof typeof FIELDS;
type Row = Record<string, unknown> & { rev?: number };

export const meta = (facts: Records | Step): Meta => (facts instanceof Step ? facts.get<Meta>("meta") : (facts.meta as Meta | undefined)) ?? { title: "Grounds", updated: "", rev: 0, chief: null };

const show = (field: string, value: unknown): string =>
	value === undefined || value === "" || value === null ? "nothing" : field === "state" ? STATES[value as keyof typeof STATES] ?? String(value) : typeof value === "object" ? "set" : String(value);

export function changed(facts: Records, hand: Records, change: Change, by: By, now: Now): Outcome {
	const f = new Step(facts), h = new Step(hand);
	const { rev: before } = meta(facts);
	const rev = before + 1;
	const bad: string[] = [];
	const logs: Omit<Log, "rev">[] = [];
	const via = change.import === true ? "import" : change.dump === undefined ? undefined : `dump:${change.dump.id}`;
	const news = change.import !== true;
	const kept = new Set(f.of<Lane>("lane").filter(([id]) => by.lanes.includes(id)).map(([, lane]) => lane.area));
	const mine = (area: string | undefined) => by.chief || (area !== undefined && kept.has(area));

	for (const part of ["rules", "sources", "slots", "lanes", "traces", "dump", "import"] as const)
		if (!by.chief && change[part] !== undefined) bad.push(`${part}: only the chief changes these; tell it`);
	if (bad.length > 0) throw new Refused(bad);

	/** Notes the change of record `key`; refused when somebody changed it after `base`. */
	const note = (key: string, area: string | undefined, what: string) => {
		const had = (facts[key] as Row | undefined)?.rev ?? 0;
		if (change.base !== undefined && had > change.base) bad.push(`${key} changed after rev ${change.base}; read it again. Now: ${JSON.stringify(facts[key]).slice(0, 2_000)}`);
		logs.push({ at: now.at, target: key, ...(area === undefined ? {} : { area }), change: what.slice(0, 2_000), why: change.why, ...(via === undefined ? {} : { via }) });
	};
	const areaOf = (kind: Kind, row: Row, id: string): string | undefined =>
		kind === "area" ? id : kind === "item" || kind === "lane" ? (row.area as string) : kind === "rule" ? (row.scope === "all" ? undefined : f.get<Item>(`item:${String(row.scope)}`)?.area ?? (row.scope as string)) : undefined;

	const edit = (kind: Kind, given: unknown, at: string, fresh: Row | null) => {
		if (typeof given !== "object" || given === null || Array.isArray(given)) return void bad.push(`${at}: an object with an id`);
		const { id, say, ...fields } = given as Row & { id?: unknown; say?: unknown };
		if (!isId(id)) return void bad.push(`${at}: id is lower-case letters, digits and -, at most 64`);
		const where = `${at} ${id}`;
		const found = [...known(where, fields, FIELDS[kind]), ...(say === undefined ? [] : sentence(`${where} say`, say, 600))];
		const key = `${kind}:${id}`;
		const old = f.get<Row>(key);
		if (old === undefined) for (const other of Object.keys(FIELDS)) if (other !== kind && other !== "lane" && kind !== "lane" && f.has(`${other}:${id}`)) found.push(`${where}: ${id} is the id of ${other === "area" ? "a Field" : `another ${other}`}`);
		if (old === undefined && fresh === null) found.push(`${where}: there is none`);
		const row: Row = old === undefined ? { ...fresh } : { ...old };
		for (const [field, value] of Object.entries(fields)) if (value === null || value === "") delete row[field]; else row[field] = value;
		found.push(...rowProblems(kind, where, row, f, by.chief));
		if (kind === "area" && f.of<Area>("area").some(([other, area]) => other !== id && area.row === row.row && area.col === row.col)) found.push(`${where}: another Field has that place on the map`);
		if (!by.chief) {
			if (kind === "area" && (old === undefined || Object.keys(fields).some((field) => field !== "line"))) found.push(`${where}: a Keeper changes only the line of its Field`);
			if (Object.hasOwn(fields, "theme")) found.push(`${where} theme: the chief's`);
			if (!mine(areaOf(kind, row, id)) || (old !== undefined && !mine(areaOf(kind, old, id)))) found.push(`${where}: another Field's; tell the chief`);
		}
		if (found.length > 0) return void bad.push(...found);
		const fieldsNow = FIELDS[kind].filter((field) => !same(old?.[field], row[field]));
		if (old !== undefined && fieldsNow.length === 0) return;
		row.rev = rev;
		if (old === undefined) row.n ??= 1 + Math.max(-1, ...f.of<{ n?: number }>(kind).map(([, one]) => one.n ?? 0));
		if (kind === "area" || kind === "lane") delete row.n;
		if (kind === "item") {
			if (old === undefined) { if (news) row.born = now.at; }
			else if (news) {
				const was = Object.fromEntries(REMEMBERED.filter((field) => fieldsNow.includes(field as never)).map((field) => [field, String(old[field] ?? "")]));
				if (Object.keys(was).length > 0) row.past = [[now.at, was], ...((old.past as Item["past"]) ?? [])].slice(0, PAST);
			}
		}
		if (news && (kind === "item" || kind === "area")) row.changed = now.at;
		const what = old === undefined ? `New: ${String(row.title ?? row.words ?? row.name)}` : fieldsNow.map((field) => `${NAMES[field] ?? field}: ${show(field, old[field])} → ${show(field, row[field])}`).join("; ");
		const area = areaOf(kind, row, id);
		note(key, area, (say as string | undefined) ?? what);
		// A plant that moved is news in the Field it left, too.
		if (kind === "item" && old !== undefined && old.area !== row.area) logs.push({ ...logs.at(-1)!, area: old.area as string });
		f.set(key, row);
	};

	// A Field first, then what stands in it.
	for (const [n, row] of (change.areas ?? []).entries()) edit("area", row, `areas[${n}]`, {});
	for (const [n, row] of (change.lanes ?? []).entries()) edit("lane", row, `lanes[${n}]`, { doing: "", lead: null });
	for (const [n, row] of (change.items ?? []).entries()) edit("item", row, `items[${n}]`, { kind: "matter", state: "idea", last: now.day });
	for (const [n, given] of (change.happened ?? []).entries()) happened(given, `happened[${n}]`);
	for (const [n, row] of (change.rules ?? []).entries()) edit("rule", row, `rules[${n}]`, { date: now.day, scope: "all", by: "said" });
	for (const [n, row] of (change.sources ?? []).entries()) edit("source", row, `sources[${n}]`, {});

	function happened(given: unknown, where: string) {
		const { item: id, date = now.day, text, ref = "", was, ...rest } = (typeof given === "object" && given !== null ? given : {}) as Record<string, unknown>;
		const item = typeof id === "string" ? f.get<Item>(`item:${id}`) : undefined;
		const found = [...Object.keys(rest).map((key) => `${where}: no field ${key}; there are item, date, text, ref, was`), ...sentence(`${where} text`, text, 2_000)];
		if (item === undefined) found.push(`${where} item: there is no plant ${JSON.stringify(id)}`);
		else if (!mine(item.area)) found.push(`${where} item: another Field's; tell the chief`);
		if (!isDay(date)) found.push(`${where} date: a day like 2026-12-29`);
		if (typeof ref !== "string") found.push(`${where} ref: where it is from, a text`);
		else found.push(...longest(`${where} ref`, ref, 1_000), ...secret(`${where} ref`, ref));
		if (found.length > 0 || item === undefined) return void bad.push(...found);
		let story = [...(item.story ?? [])];
		if (story.some(([day, said]) => day === date && said === text)) return;
		if (was !== undefined) {
			const wrong = story.filter(([, said]) => said === was);
			if (wrong.length !== 1) return void bad.push(`${where} was: ${wrong.length} lines of ${String(id)} say that`);
			story = story.filter(([, said]) => said !== was);
		}
		// An addition undoes nobody's work, so it needs no base.
		story = [[date as string, text as string, ref as string] as [string, string, string], ...story].sort((a, b) => (a[0] < b[0] ? 1 : a[0] > b[0] ? -1 : 0)).slice(0, STORIES);
		f.set(`item:${String(id)}`, { ...item, story, last: [item.last ?? "", date as string].sort().at(-1), rev, ...(news ? { changed: now.at } : {}) });
		logs.push({ at: now.at, target: `item:${String(id)}`, area: item.area, change: `${was === undefined ? "" : "Corrected: "}${text as string}`, why: change.why, ...(via === undefined ? {} : { via }) });
	}

	for (const id of change.drop ?? []) {
		const key = f.has(id) ? id : (["item", "rule", "source", "area", "lane"].map((kind) => `${kind}:${id}`).find((one) => f.has(one)));
		if (key === undefined) continue; // Gone already.
		const [kind, name] = [key.slice(0, key.indexOf(":")) as Kind, key.slice(key.indexOf(":") + 1)];
		if (!Object.hasOwn(FIELDS, kind)) { bad.push(`drop: ${id} is no Field, plant, rule, source or lane`); continue; }
		const row = f.get<Row>(key)!;
		if (!by.chief && !(kind === "item" && mine(row.area as string))) { bad.push(`drop: ${id} is not yours; tell the chief`); continue; }
		note(key, areaOf(kind, row, name), `Taken out: ${String(row.title ?? row.words ?? row.name)}`);
		if (kind === "lane") for (const [entry] of f.of("entry")) if (entry.startsWith(`${name}/`)) leave(f, h, entry);
		f.set(key, undefined);
	}

	if (change.slots !== undefined) {
		const slots = change.slots as Slot[];
		bad.push(...slotProblems(slots, f));
		if (bad.length === 0 && !same(f.get("slots") ?? [], slots)) {
			f.set("slots", slots);
			logs.push({ at: now.at, target: "slots", change: "The long-term themes", why: change.why, ...(via === undefined ? {} : { via }) });
		}
	}
	if (change.traces !== undefined) {
		const all = { ...f.get<Traces>("traces") };
		if (typeof change.traces !== "object" || change.traces === null) bad.push("traces: { day: { field or theme: count } }");
		else for (const [day, counts] of Object.entries(change.traces)) {
			if (!isDay(day)) bad.push(`traces: ${day} is no day`);
			else if (counts === null) delete all[day];
			else if (!isCounts(counts)) bad.push(`traces ${day}: counts are whole numbers`);
			else all[day] = counts as Record<string, number>;
		}
		f.set("traces", Object.fromEntries(Object.entries(all).sort(([a], [b]) => (a < b ? -1 : 1)).slice(-DAYS)));
	}
	if (change.dump !== undefined) {
		const { id, words, reply } = change.dump;
		if (!isId(id)) bad.push("dump: id is lower-case letters, digits and -");
		bad.push(...secret("dump reply", reply));
		const old = f.get<Dump>(`dump:${id}`), poured = h.get<Poured>(`sent:${id}`);
		// What the person wrote here stands; an agent gives the words only of what was said elsewhere.
		const said = poured?.text ?? old?.words ?? words;
		if (old === undefined || old.reply !== reply || old.words !== said) {
			f.set(`dump:${id}`, { at: old?.at ?? now.at, ...(said === undefined || said === "" ? {} : { words: said }), reply });
			for (const [gone] of f.of<Dump>("dump").sort(([, a], [, b]) => (a.at < b.at ? 1 : -1)).slice(DUMPS)) f.set(`dump:${gone}`, undefined);
			if (logs.length === 0) logs.push({ at: now.at, target: `dump:${id}`, change: reply, why: change.why, ...(via === undefined ? {} : { via }) });
		}
		h.set(`sent:${id}`, undefined);
	}
	take(f, h, change.taken ?? [], by, now, bad);
	return settle(facts, f, h, bad, logs, rev, now);
}

/** An entry goes, and with it the answer to it. Words not sent stay: the page makes a note of them. */
function leave(f: Step, h: Step, entry: string): void {
	f.set(`entry:${entry}`, undefined);
	h.set(`said:${entry}`, undefined);
	h.set(`taken:${entry}`, undefined);
}

function take(f: Step, h: Step, taken: NonNullable<Change["taken"]>, by: By, now: Now, bad: string[]): void {
	const fields = new Set(f.of<Lane>("lane").filter(([id]) => by.lanes.includes(id)).map(([, lane]) => lane.area));
	for (const { id, what } of taken) {
		const plant = h.get<{ plant?: string | null }>(`note:${id}`)?.plant ?? (h.has(`edit:${id}`) ? id.split("|")[0] : undefined);
		if (!["said", "note", "edit"].some((kind) => h.has(`${kind}:${id}`))) bad.push(`taken: the person said nothing under ${id}`);
		else if (!by.chief && !by.lanes.includes(id.split("/")[0]!) && !fields.has(plant?.startsWith("f:") ? plant.slice(2) : f.get<Item>(`item:${plant ?? ""}`)?.area ?? "")) bad.push(`taken: ${id} is not of your Field`);
		else if (h.get<Taken>(`taken:${id}`)?.what !== what) h.set(`taken:${id}`, { at: now.at, what });
	}
}

/** Everything lane `lane` has before the person now. An entry left out goes. */
export function published(facts: Records, hand: Records, lane: string, doing: string | undefined, given: readonly unknown[], taken: Change["taken"], by: By, now: Now): Outcome {
	const f = new Step(facts), h = new Step(hand), rev = meta(facts).rev + 1;
	const corner = f.get<Lane>(`lane:${lane}`);
	if (corner === undefined) throw new Refused([`lane: there is no ${lane}${by.chief ? `; there are ${f.of("lane").map(([id]) => id).join(", ") || "none yet"}` : ""}`]);
	if (!by.chief && !by.lanes.includes(lane)) throw new Refused([`lane: ${lane} has another Keeper`]);
	const bad: string[] = doing === undefined ? [] : sentence("doing", doing, 300);
	const ids = new Set<string>();
	for (const [n, one] of given.entries()) {
		if (typeof one !== "object" || one === null) { bad.push(`entries[${n}]: an object`); continue; }
		const { id, ...entry } = one as Record<string, unknown>;
		const problems = entryProblems(one as Record<string, unknown>, `entries[${n}] ${String(id ?? "")}`.trim(), (item) => f.has(`item:${item}`));
		if (ids.has(id as string)) problems.push(`entries[${n}] ${String(id)}: that id is there twice`);
		ids.add(id as string);
		bad.push(...problems);
		if (problems.length > 0) continue;
		const key = `entry:${lane}/${id as string}`;
		const old = f.get<Entry>(key);
		// An emptied list of plants is none.
		if (Array.isArray(entry.item) && entry.item.length === 0) delete entry.item;
		const next = { ...entry, lane, n, area: "", row: 0, col: 0, at: old !== undefined && same(told(old), told(entry)) ? old.at : now.at };
		f.set(key, next);
	}
	if (bad.length === 0) for (const [entry] of f.of("entry")) if (entry.startsWith(`${lane}/`) && !ids.has(entry.slice(lane.length + 1))) leave(f, h, entry);
	if (doing !== undefined && doing !== corner.doing) f.set(`lane:${lane}`, { ...corner, doing, at: now.at });
	take(f, h, taken ?? [], by, now, bad);
	return settle(facts, f, h, bad, [], rev, now);
}

/** What an entry tells: a later check, a longer brief or another place is no news. */
const told = (entry: object): object => Object.fromEntries(Object.entries(entry).filter(([key]) => !["at", "n", "row", "col", "area", "item", "checked", "brief", "lane"].includes(key)));

/** What follows from the rest, the last checks, and the new revision when anything changed. */
export function settle(before: Records, f: Step, h: Step, bad: string[], logs: readonly Omit<Log, "rev">[], rev: number, now: Now): Outcome {
	if (bad.length > 0) throw new Refused(bad);
	// A plant that is gone feeds no theme.
	const slots = f.get<Slot[]>("slots");
	if (slots !== undefined) f.set("slots", slots.map((slot) => ({ ...slot, strands: slot.strands.map(([name, ids]) => [name, ids.filter((id) => f.has(`item:${id}`))]) })));
	const raised = new Map<string, string>();
	for (const [id, rule] of f.of<Rule>("rule").sort(([, a], [, b]) => a.n - b.n)) {
		for (const one of [...(rule.raises ?? "").split(" ").filter(Boolean), ...(rule.scope === "all" ? [] : [rule.scope])]) if (!f.has(`item:${one}`) && !f.has(`area:${one}`)) bad.push(`rule ${id}: there is no Field or plant ${one}; change the rule in the same change`);
		for (const one of (rule.raises ?? "").split(" ").filter(Boolean)) raised.set(one, id);
	}
	const areas = new Map(f.of<Area>("area"));
	const derive = (key: string, id: string, row: Row) => {
		const { raised: _old, ...rest } = row;
		f.set(key, raised.has(id) ? { ...rest, raised: raised.get(id) } : rest);
	};
	for (const [id, area] of areas) derive(`area:${id}`, id, area as unknown as Row);
	for (const [id, item] of f.of<Item>("item")) {
		if (!areas.has(item.area)) bad.push(`item ${id}: there is no Field ${item.area}`);
		derive(`item:${id}`, id, item as unknown as Row);
	}
	for (const [id, lane] of f.of<Lane>("lane")) {
		const area = areas.get(lane.area);
		if (area === undefined) bad.push(`lane ${id}: there is no Field ${lane.area}`);
		else f.set(`lane:${id}`, { ...lane, row: area.row });
	}
	for (const [id, entry] of f.of<Entry>("entry")) {
		const about = [entry.item ?? []].flat();
		for (const one of about) if (!f.has(`item:${one}`)) bad.push(`entry ${id} is about ${one}, which would be gone; publish the lane without it first`);
		const home = f.get<Item>(`item:${about[0] ?? ""}`)?.area ?? f.get<Lane>(`lane:${entry.lane}`)?.area;
		const area = areas.get(home ?? "");
		if (area !== undefined) f.set(`entry:${id}`, { ...entry, area: area.name, row: area.row, col: area.col });
	}
	if (bad.length > 0) throw new Refused(bad);
	const keys = [...f.patch.keys()];
	if (keys.length === 0) return { facts: f, hand: h, keys, rev: rev - 1 };
	let n = Math.max(0, ...f.of("log").map(([id]) => Number(id)));
	for (const log of logs) if (log.via !== "import" && !log.target.startsWith("source:")) f.set(`log:${++n}`, { ...log, rev });
	for (const [old] of f.of("log").sort(([a], [b]) => Number(b) - Number(a)).slice(LOGS)) f.set(`log:${old}`, undefined);
	f.set("meta", { ...meta(before), ...f.get<Meta>("meta"), updated: now.at, rev });
	return { facts: f, hand: h, keys, rev };
}

/** What is wrong with a record as a change would leave it. */
function rowProblems(kind: Kind, where: string, row: Row, f: Step, chief = true): string[] {
	const bad: string[] = [];
	const need = { area: ["name", "row", "col"], item: ["area", "title", "source"], rule: ["words"], source: ["name"], lane: ["name", "area"] }[kind];
	for (const field of need) if (row[field] === undefined || row[field] === "") bad.push(`${where}: needs ${field}`);
	for (const [field, most] of Object.entries(TEXTS)) {
		const value = row[field];
		if (value === undefined || !(FIELDS[kind] as readonly string[]).includes(field)) continue;
		if (typeof value !== "string") bad.push(`${where} ${field}: a text`);
		else bad.push(...longest(`${where} ${field}`, value, most), ...secret(`${where} ${field}`, value));
	}
	const one = (field: string, values: readonly string[]) => row[field] !== undefined && !values.includes(row[field] as string) && bad.push(`${where} ${field}: one of ${values.join(", ")}`);
	if (kind === "area") for (const field of ["row", "col"]) if (row[field] !== undefined && !(Number.isInteger(row[field]) && (row[field] as number) >= 0 && (row[field] as number) < 100)) bad.push(`${where} ${field}: a whole number from 0`);
	if (kind === "item") {
		if (row.state === "you" || row.state === "done") bad.push(`${where} state: ${row.state === "you" ? "what waits for the person follows from an open entry (publish)" : "what is done leaves with drop, or rests with stop"}`);
		else one("state", Object.keys(STATES));
		one("kind", ["project", "matter"]);
		for (const field of ["last", "due"]) if (row[field] !== undefined && !isDay(row[field])) bad.push(`${where} ${field}: a day like 2026-12-29`);
		if (row.theme !== undefined && row.theme !== true) bad.push(`${where} theme: true, or null to clear`);
		const garden = (row.links as Item["links"])?.garden;
		if (row.links !== undefined && !(typeof garden?.session === "string" && typeof garden.garden === "string" && Object.keys(row.links as object).length === 1)) bad.push(`${where} links: { garden: { session, garden } }`);
	}
	if (kind === "item" || kind === "lane") if (row.area !== undefined && !f.has(`area:${String(row.area)}`)) bad.push(`${where} area: there is no Field ${JSON.stringify(row.area)}${chief ? `; there are ${f.of("area").map(([id]) => id).join(", ") || "none yet"}` : ""}`);
	if (kind === "lane" && row.lead !== null && typeof row.lead !== "string") row.lead = null;
	if (kind === "rule") {
		one("by", ["said", "agreed"]);
		if (!isDay(row.date)) bad.push(`${where} date: a day like 2026-12-29`);
		for (const field of ["scope", "raises"]) if (row[field] !== undefined && typeof row[field] !== "string") bad.push(`${where} ${field}: ${field === "scope" ? "all, or an id" : "ids with spaces between"}`);
	}
	if (kind === "source") {
		if (row.read_to !== undefined && !/^\d{4}-\d\d-\d\d( ([01]\d|2[0-3]):[0-5]\d)?$/.test(String(row.read_to))) bad.push(`${where} read_to: like 2026-12-25 16:30`);
		if (row.read_to === undefined && row.gap === undefined) bad.push(`${where}: needs read_to or gap`);
	}
	return bad;
}

/** Facts without what a change left: change `rev` taken back, by the records as they were before it. */
export function undone(facts: Records, hand: Records, rev: number, keys: readonly string[], earlier: Records, by: string, now: Now): Outcome {
	const f = new Step(facts), h = new Step(hand), next = meta(facts).rev + 1, bad: string[] = [], logs: Omit<Log, "rev">[] = [];
	const why = `${by} took change ${rev} back`;
	for (const key of keys) {
		const kind = key.slice(0, key.indexOf(":"));
		if (!Object.hasOwn(FIELDS, kind)) continue;
		const now_ = facts[key] as Row | undefined, was = earlier[key] as Row | undefined;
		const fields = (row: Row | undefined) => row && Object.fromEntries([...FIELDS[kind as Kind], "story"].map((field) => [field, row[field]]));
		// Only what followed from it, such as who puts it first.
		if (same(fields(now_), fields(was))) continue;
		if (now_ !== undefined && now_.rev !== rev) { bad.push(`${String(now_.title ?? now_.name ?? key)} has changed since; tell an agent what should be different`); continue; }
		if (now_ === undefined && was !== undefined && f.has(key)) continue;
		if (was === undefined) f.set(key, undefined);
		else {
			const remembered = kind !== "item" || now_ === undefined ? {} : { past: [[now.at, Object.fromEntries(REMEMBERED.filter((field) => !same(now_[field], was[field])).map((field) => [field, String(now_[field] ?? "")]))], ...((now_.past as Item["past"]) ?? [])].slice(0, PAST) };
			f.set(key, { ...was, ...remembered, rev: next, ...(kind === "item" || kind === "area" ? { changed: now.at } : {}) });
		}
		const row = (was ?? now_)!;
		logs.push({ at: now.at, target: key, ...(kind === "item" ? { area: row.area as string } : {}), change: `Taken back: ${String(row.title ?? row.words ?? row.name)}`, why });
	}
	// An entry that went with its lane comes back with it; one that is there is as its Keeper last published it.
	for (const key of keys) if (key.startsWith("entry:") && facts[key] === undefined && f.has(`lane:${key.slice(6).split("/")[0]}`)) f.set(key, earlier[key]);
	if (keys.includes("slots") && !same(facts.slots, earlier.slots)) {
		if (f.of<Log>("log").some(([, log]) => log.target === "slots" && log.rev > rev)) bad.push("The long-term themes have changed since; tell an agent what should be different");
		else {
			f.set("slots", earlier.slots);
			logs.push({ at: now.at, target: "slots", change: "Taken back: the long-term themes", why });
		}
	}
	const outcome = settle(facts, f, h, bad, logs, next, now);
	if (outcome.keys.length === 0) throw new Refused(["Nothing of that change stands any more"]);
	return outcome;
}

/** What is wrong with the long-term themes. */
function slotProblems(slots: unknown, f: Step): string[] {
	const bad: string[] = [];
	if (!Array.isArray(slots)) return ["slots: a list of { id, name, words, strands }"];
	for (const [n, slot] of (slots as Slot[]).entries()) {
		const where = `slots[${n}]`;
		if (typeof slot !== "object" || slot === null) { bad.push(`${where}: { id, name, words, strands }`); continue; }
		bad.push(...known(where, slot, ["id", "name", "words", "lead", "ends", "strands"]), ...sentence(`${where} name`, slot.name, 80), ...sentence(`${where} words`, slot.words, 2_000));
		if (!isId(slot.id)) bad.push(`${where}: id is lower-case letters, digits and -`);
		if (!Array.isArray(slot.strands) || !slot.strands.every((one) => Array.isArray(one) && one.length === 2 && typeof one[0] === "string" && Array.isArray(one[1]))) bad.push(`${where} strands: [[name, [plant ids]], …]`);
		else for (const id of slot.strands.flatMap(([, ids]) => ids)) if (!f.has(`item:${id}`)) bad.push(`${where}: there is no plant ${JSON.stringify(id)}`);
	}
	return bad;
}

const isText = (value: unknown): value is string => typeof value === "string";
const isObject = (value: unknown): value is Row => typeof value === "object" && value !== null && !Array.isArray(value);
const isCounts = (value: unknown) => isObject(value) && Object.values(value).every((count) => Number.isInteger(count) && (count as number) >= 0);
/** `need` are texts, `may` are texts where there are any. */
const texts = (value: unknown, need: readonly string[], may: readonly string[] = []) => isObject(value) && need.every((key) => isText(value[key])) && may.every((key) => value[key] === undefined || isText(value[key]));

/** What agents never write by `change`, and the page trusts: the shape of a record's own marks. */
function markProblems(kind: string, where: string, value: Row): string[] {
	const right = kind === "log" ? texts(value, ["at", "target", "change", "why"], ["area", "via"])
		: kind === "dump" ? texts(value, ["at", "reply"], ["words"])
		: texts(value, [], ["changed", "raised", "born", "at", "doing"]) && ["n", "row"].every((key) => value[key] === undefined || Number.isFinite(value[key]))
			&& (value.past === undefined || (Array.isArray(value.past) && value.past.every((one) => Array.isArray(one) && one.length === 2 && isText(one[0]) && isObject(one[1]) && Object.values(one[1]).every(isText))));
	return right ? [] : [`${where}: not the shape this page keeps`];
}

/** The same for what the person left: a value the page cannot draw stops it for good. */
function handRight(kind: string, value: unknown): boolean {
	if (kind === "note") return texts(value, ["id", "title", "view", "text", "at"], ["quote", "sent"]) && ((value as Row).plant === null || isText((value as Row).plant));
	if (kind === "edit") return texts(value, ["was", "text", "at"], ["title", "sent"]);
	if (kind === "said") return texts(value, ["at", "by"], ["option", "words", "sent"]);
	if (kind === "sent") return texts(value, ["at", "by", "text"], ["sent"]);
	if (kind === "taken") return texts(value, ["at", "what"]);
	if (kind === "done") return texts(value, ["at"], ["sent"]) && [undefined, true, false].includes((value as { back?: boolean }).back);
	if (kind === "ans") return texts(value, [], ["option", "text", "title"]);
	if (kind === "plan") return texts(value, ["id", "day"], ["item", "lane"]) && ["e", "at", "len"].every((key) => (value as Row)[key] === undefined || Number.isFinite((value as Row)[key]));
	if (kind === "judge") return isObject(value) && Object.values(value).every(Number.isFinite);
	if (kind === "worth" || kind === "did") return Number.isFinite(value);
	if (kind === "draft" || kind === "settings") return isObject(value);
	return isText(value);
}

/** A Grounds kept elsewhere as the first change of an empty one, beside the words `own` said here already: every record is checked as an agent's would be. */
export function brought(empty: Records, own: Records, facts: Records, hand: Records, now: Now): Outcome {
	const f = new Step(empty), h = new Step(own), bad: string[] = [], rev = meta(empty).rev + 1;
	const order = ["area", "item", "rule", "source", "lane", "entry", "dump", "log"];
	// The themes name plants: after them.
	const place = (kind: string) => (order.includes(kind) ? order.indexOf(kind) : order.length);
	const rows = Object.entries(facts).map(([key, value]) => ({ key, kind: key.slice(0, Math.max(0, key.indexOf(":"))), id: key.slice(key.indexOf(":") + 1), value: value as Row })).sort((a, b) => place(a.kind) - place(b.kind));
	for (const { key, kind, id, value } of rows) {
		if (key === "slots") { bad.push(...slotProblems(value, f)); f.set(key, value); }
		else if (key === "traces") {
			if (!isObject(value) || !Object.entries(value).every(([day, counts]) => isDay(day) && isCounts(counts))) bad.push("traces: { day: { field or theme: count } }");
			f.set(key, value);
		}
		else if (key === "meta" || key === "erased") continue;
		else if (!order.includes(kind) || typeof value !== "object" || value === null) bad.push(`${key}: there is no such record`);
		else if (Object.hasOwn(FIELDS, kind)) {
			if (!isId(id)) bad.push(`${key}: an id is lower-case letters, digits and -`);
			const own = ["n", "changed", "raised", "rev", ...(kind === "item" ? ["story", "past", "born"] : kind === "lane" ? ["doing", "row", "at"] : [])];
			const problems = [...known(key, value, [...FIELDS[kind as Kind], ...own]), ...rowProblems(kind as Kind, key, value, f)];
			if (kind === "item" && value.story !== undefined && !(Array.isArray(value.story) && value.story.every((one) => Array.isArray(one) && one.length === 3 && one.every((part) => typeof part === "string")))) problems.push(`${key} story: [day, text, source] each`);
			bad.push(...problems, ...markProblems(kind, key, value));
			f.set(key, { ...value, ...(kind === "area" || kind === "lane" ? {} : { n: value.n ?? 0 }), ...(kind === "lane" ? { doing: value.doing ?? "", lead: value.lead ?? null } : {}), rev });
		} else if (kind === "entry") {
			const [lane, own] = [id.slice(0, id.indexOf("/")), id.slice(id.indexOf("/") + 1)];
			const { lane: _lane, n, area: _area, row: _row, col: _col, at, ...said } = value;
			if (!f.has(`lane:${lane}`)) bad.push(`${key}: there is no lane ${lane}`);
			bad.push(...markProblems(kind, key, value), ...entryProblems({ ...said, id: own }, key, (item) => f.has(`item:${item}`)));
			f.set(key, { ...said, lane, n: n ?? 0, area: "", row: 0, col: 0, at: at ?? now.at });
		} else { bad.push(...markProblems(kind, key, value)); f.set(key, kind === "log" ? { ...value, rev: 0 } : value); }
	}
	for (const [key, value] of Object.entries(hand)) {
		if (key === "erased") continue;
		if (!/^(ans|belongs|did|done|draft|edit|judge|note|plan|quiet|seen|steps|worth|said|sent|taken):.|^(place|settings)$/.test(key)) bad.push(`${key}: the person keeps nothing under that`);
		else if (!handRight(key.split(":")[0]!, value)) bad.push(`${key}: not the shape this page keeps`);
		else h.set(key, value);
	}
	return settle(empty, f, h, bad, [], rev, now);
}
