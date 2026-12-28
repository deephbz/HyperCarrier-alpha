// What an agent reads: the outline, and what the person said that nobody took up; whole records by id, Field or words.
// A Keeper sees its own Fields.
import { type Area, DO, type Edit, type Entry, type Item, type Lane, type Log, type Note, type Poured, type Rule, type Said, type Source } from "../contract.ts";
import { type By, meta } from "./change.ts";
import { type Records, Step } from "./step.ts";

export type Asked = { readonly ids?: readonly string[] | undefined; readonly area?: string | undefined; readonly text?: string | undefined; readonly log?: number | undefined };

export const isOpen = (entry: Entry, said: Said | undefined): boolean =>
	(entry.kind === "choose" || entry.kind === "do") && (said?.option === undefined || said.option === DO.part || said.option === DO.later);

/** The day an open entry comes to the front, "" for at once; `null` when nothing presses: no last day, nothing that stands still. */
export function starts(entry: Entry, said: Said | undefined): string | null {
	const { by, from, stalls } = entry, before = (day: string, days: number) => new Date(Date.parse(`${day}T12:00Z`) - days * 864e5).toISOString().slice(0, 10);
	if (by === undefined && stalls === undefined) return null;
	if (said?.option === DO.later) {
		// Back after two days, never later than the day before its last.
		const back = before(said.at.slice(0, 10), -2);
		return by === undefined || back < before(by, 1) ? back : before(by, 1);
	}
	return from ?? (by === undefined ? "" : before(by, 7));
}

export function look(facts: Records, hand: Records, asked: Asked, by: By): unknown {
	const f = new Step(facts), h = new Step(hand), now = meta(facts);
	const lanes = f.of<Lane>("lane"), kept = new Set(lanes.filter(([id]) => by.lanes.includes(id)).map(([, lane]) => lane.area));
	const mine = (area: string | undefined) => by.chief || (area !== undefined && kept.has(area));
	const items = f.of<Item>("item").filter(([, item]) => mine(item.area)).sort(([, a], [, b]) => a.n - b.n);
	const entries = f.of<Entry>("entry").filter(([, entry]) => by.chief || by.lanes.includes(entry.lane)).sort(([, a], [, b]) => a.n - b.n);
	const whole = (chosen: readonly [string, Item][]) => {
		const ids = new Set(chosen.map(([id]) => id));
		return {
			rev: now.rev,
			items: chosen.map(([id, item]) => ({ id, ...item })),
			entries: entries.filter(([, entry]) => [entry.item ?? []].flat().some((id) => ids.has(id))).map(([id, entry]) => ({ id, ...entry })),
			notes: h.of<Note>("note").filter(([, note]) => note.sent !== undefined && ids.has(note.plant ?? "")).map(([id, note]) => ({ ...note, id, taken: h.get(`taken:${id}`) })),
		};
	};
	if (asked.ids !== undefined) {
		const found = whole(items.filter(([id]) => asked.ids!.includes(id)));
		const others = Object.fromEntries(asked.ids.flatMap((id) => (by.chief ? ["area", "rule", "source", "dump", "entry", "lane"] : ["entry"]).filter((kind) => f.has(`${kind}:${id}`) && (by.chief || entries.some(([one]) => one === id))).map((kind) => [`${kind}:${id}`, f.get(`${kind}:${id}`)])));
		return { ...found, ...(Object.keys(others).length > 0 ? { others } : {}), missing: asked.ids.filter((id) => !found.items.some((item) => item.id === id) && !Object.keys(others).some((key) => key.endsWith(`:${id}`))) };
	}
	if (asked.text !== undefined) {
		const words = asked.text.toLowerCase();
		return whole(items.filter(([id, item]) => (asked.area === undefined || item.area === asked.area) && `${id} ${JSON.stringify(item)}`.toLowerCase().includes(words)));
	}
	if (asked.area !== undefined) return whole(items.filter(([, item]) => item.area === asked.area));
	if (asked.log !== undefined) return { rev: now.rev, log: f.of<Log>("log").filter(([, log]) => mine(log.area)).sort(([a], [b]) => Number(b) - Number(a)).slice(0, asked.log).map(([n, log]) => ({ n: Number(n), ...log })) };
	const untaken = (id: string, at: string | undefined) => at !== undefined && !h.has(`taken:${id}`);
	const near = (plant: string | null) => by.chief || (plant !== null && kept.has(plant.startsWith("f:") ? plant.slice(2) : f.get<Item>(`item:${plant}`)?.area ?? ""));
	return {
		rev: now.rev, title: now.title, ...(now.sample ? { sample: "An invented example stands here; your first change takes it away." } : {}),
		you: { chief: by.chief, lanes: by.lanes },
		areas: f.of<Area>("area").filter(([id]) => mine(id)).sort(([, a], [, b]) => a.row - b.row || a.col - b.col).map(([id, area]) => ({ id, name: area.name, row: area.row, col: area.col, line: area.line, items: items.filter(([, item]) => item.area === id).map(([one, item]) => [one, item.title, item.state, ...(item.due === undefined ? [] : [item.due])]) })),
		lanes: lanes.filter(([id]) => by.chief || by.lanes.includes(id)).map(([id, lane]) => ({ id, area: lane.area, lead: lane.lead, doing: lane.doing })),
		open: entries.filter(([id, entry]) => isOpen(entry, h.get(`said:${id}`))).map(([id, entry]) => ({ id, title: entry.title, by: entry.by, stalls: entry.stalls })),
		...(by.chief ? { rules: f.of<Rule>("rule").map(([id, rule]) => ({ id, ...rule })), sources: f.of<Source>("source").map(([id, source]) => ({ id, ...source })) } : {}),
		/** The person's words nobody took up yet: `dump` or `taken` in a change, or `taken` in a publish, answers them. */
		inbox: {
			dumps: by.chief ? h.of<Poured>("sent").map(([id, dump]) => ({ id, at: dump.at, words: dump.text })) : [],
			answers: h.of<Said>("said").filter(([id, said]) => entries.some(([one]) => one === id) && untaken(id, said.sent)).map(([id, said]) => ({ id, title: f.get<Entry>(`entry:${id}`)?.title, option: said.option, words: said.words, at: said.at })),
			notes: h.of<Note>("note").filter(([id, note]) => untaken(id, note.sent) && near(note.plant)).map(([id, note]) => ({ id, plant: note.plant, quote: note.quote, text: note.text, at: note.at })),
			edits: h.of<Edit>("edit").filter(([id, edit]) => untaken(id, edit.sent) && near(id.split("|")[0]!)).map(([id, edit]) => ({ id, was: edit.was, text: edit.text, at: edit.at })),
		},
	};
}
