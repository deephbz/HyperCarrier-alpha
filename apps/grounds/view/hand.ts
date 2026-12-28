// What the person did, one flat key each, so two screens never collide. The page writes its own keys only: what an answer
// or a note became once sent (`said:`, `sent:`, `taken:`, the `sent` stamp) is the server's to say.
import type { Edit, Note, Poured, Said, Settings, Taken } from "../contract.ts";
import { PAGE_BARE, PAGE_KEYS } from "../contract.ts";

export type Plan = { id: string; item?: string; lane?: string; day: string; e: number; at?: number; len?: number };
export type Writing = { id?: string; plant: string | null; quote?: string; text: string; view: string; at?: string };
type Table<T> = Record<string, T>;
export type Hand = {
	plan: Table<Plan>;
	/** The week's one step of a road: `<road>:<monday>`. */
	steps: Table<string>;
	judge: Table<Table<number>>;
	worth: Table<number>;
	belongs: Table<string>;
	note: Table<Note>;
	/** Not sent yet. */
	ans: Table<{ option?: string; text?: string; title?: string }>;
	did: Table<number>;
	quiet: Table<string>;
	done: Table<{ at: string; sent?: string; back?: boolean }>;
	edit: Table<Edit>;
	said: Table<Said>;
	sent: Table<Poured>;
	taken: Table<Taken>;
	seen: Table<string>;
	/** Begun and not finished: the dump, a note, an edit, a step. */
	draft: { whole?: { text: string }; note?: Writing; edit?: { id: string; title: string; text: Table<string> }; step?: { k: string; text: string } };
	place: string | null;
	settings: Settings;
};
export type Flat = Record<string, unknown>;

const TABLES = [...PAGE_KEYS, "said", "sent", "taken"] as const;
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
export const copy = <T>(value: T): T => (value === undefined ? value : (JSON.parse(JSON.stringify(value)) as T));

export const emptyHand = (): Hand => ({
	plan: {}, steps: {}, judge: {}, worth: {}, belongs: {}, note: {}, ans: {}, did: {}, quiet: {}, done: {}, edit: {}, said: {}, sent: {}, taken: {}, seen: {}, draft: {}, place: null, settings: {},
});

export function flat(hand: Hand): Flat {
	const all: Flat = {};
	for (const table of TABLES)
		for (const [key, value] of Object.entries(hand[table])) if (value !== undefined && !(table === "judge" && Object.keys(value as object).length === 0)) all[`${table}:${key}`] = value;
	if (hand.place !== null) all.place = hand.place;
	if (Object.keys(hand.settings).length > 0) all.settings = hand.settings;
	return copy(all);
}

export function handOf(all: Readonly<Flat>): Hand {
	const hand = emptyHand();
	for (const [key, value] of Object.entries(copy(all))) {
		const cut = key.indexOf(":");
		const table = key.slice(0, cut) as (typeof TABLES)[number];
		if (key === "place") hand.place = value as string;
		else if (key === "settings") hand.settings = value as Settings;
		else if (TABLES.includes(table)) (hand[table] as Table<unknown>)[key.slice(cut + 1)] = value;
	}
	return hand;
}

/** What turns `before` into `after`; `null` where a key goes. */
export const changesOf = (before: Readonly<Flat>, after: Readonly<Flat>): Flat =>
	Object.fromEntries([...new Set([...Object.keys(before), ...Object.keys(after)])].filter((key) => !same(before[key], after[key])).map((key) => [key, after[key] ?? null]));

export function changed(before: Readonly<Flat>, changes: Readonly<Flat>): Flat {
	const after = { ...before };
	for (const [key, value] of Object.entries(changes)) if (value === null) delete after[key];
		else after[key] = value;
	return after;
}

/** The page writes these; the rest is the server's. */
export const isOwn = (key: string) => (PAGE_BARE as readonly string[]).includes(key) || (PAGE_KEYS as readonly string[]).includes(key.slice(0, key.indexOf(":")));
export const isWords = (key: string) => /^(ans|note|edit|steps|draft):/.test(key);
