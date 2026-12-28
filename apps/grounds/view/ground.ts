// One open page: the facts, the person's hand, where they look, and what follows from the three. The views read it and
// give HTML; `actions.ts` changes it; `page.ts` draws.
import { DO } from "../contract.ts";
import { isOpen, starts } from "../core/look.ts";
import type { texts } from "../texts.ts";
import { add, days, gap, local, monday, short, today, weekday } from "./days.ts";
import { type Hand, type Plan, type Writing } from "./hand.ts";
import { esc } from "./html.ts";
import { listed, opened } from "./mask.ts";
import type { Field, Plant, Report, World } from "./world.ts";

type Texts = typeof texts;
export type T = <K extends keyof Texts>(key: K, ...args: Texts[K] extends (...args: infer A) => string ? A : []) => string;

export const VIEWS = ["map", "outline", "calendar", "mile"] as const;
export type ViewName = (typeof VIEWS)[number] | "record";
/** What a plant shows: its own state, or that an ask of it waits, or that the person marked it done. */
export type Shown = "you" | "go" | "yet" | "oth" | "stop" | "idea" | "done";
export const ORDER: readonly Shown[] = ["you", "go", "yet", "oth", "stop", "idea", "done"];
export type Judged = "value" | "urgent" | "want" | "energy";
export const JUDGED: readonly (readonly [Judged, string])[] = [["value", "v"], ["urgent", "u"], ["want", "i"], ["energy", "e"]];
export type Edited = "title" | "purpose" | "next";
export const EDITED: readonly Edited[] = ["title", "purpose", "next"];
export type Dated = { id: string; ask?: string; title: string; shown: Shown };
export type Road = { id: string; name: string; words: string; lead?: string; strands: readonly (readonly [string, readonly string[]])[]; free?: true; given?: true };

export type Look = {
	view: ViewName;
	area: string | null;
	item: string | null;
	ask: string | null;
	/** The plant whole, not a glance. */
	deep: boolean;
	/** On a narrow page: the panel over the view, and whether only its head shows. */
	panel: boolean;
	peek: boolean;
	cal: { mode: "day" | "week" | "month"; day: string };
	mile: { mode: "week" | "month"; day: string; lane: number };
	open: Record<string, boolean>;
	/** A plant as it was, `n` changes ago. */
	old: { id: string; n: number } | null;
	log: string | null;
	basket: boolean;
	dump: string | null;
	/** The dump whose reply was read. */
	hush: string | null;
};

export const firstLook = (): Look => ({
	view: "map", area: null, item: null, ask: null, deep: false, panel: false, peek: false,
	cal: { mode: "month", day: today() },
	mile: { mode: "week", day: weekday(today()) >= 5 ? add(monday(today()), 7) : today(), lane: 0 },
	open: {}, old: null, log: null, basket: false, dump: null, hush: null,
});

const QUIET_DAYS = 28;
const LATER_DAYS = 2;

export class Ground {
	world: World;
	hand: Hand;
	look: Look = firstLook();
	readonly t: T;
	/** Whether the person may write here. */
	writes = false;
	narrow = false;
	over: "find" | "keys" | null = null;
	query = "";
	hit = 0;
	/** What waits for a day: a plant's id, or `plan:<id>`. */
	carry: string | null = null;
	/** The last press came from the keyboard. */
	keyed = false;
	stepping = false;
	focus: string | null = null;
	writing: Writing | null = null;
	editing: string | null = null;
	editText: Record<string, string> = {};
	whole = "";
	stepEdit: string | null = null;
	stepText: string | null = null;
	/** Which proposal a road shows. */
	alt: Record<string, number> = {};
	sending: string | null = null;
	failed: string | null = null;
	sentSay = "";
	mineDump: string | null = null;
	/** The outline's rows, in the order drawn: the arrow keys walk them. */
	rows: string[] = [];
	#dated: ReadonlyMap<string, readonly Dated[]> | undefined;

	constructor(t: T, world: World, hand: Hand) {
		this.t = t;
		this.world = world;
		this.hand = hand;
	}

	// ---------- words ----------
	/** For lists, the map and search: amounts hidden while the setting is on. */
	listed(text: unknown): string {
		const words = String(text ?? "");
		return this.hand.settings.mask === false ? words : listed(words);
	}
	s(text: unknown): string {
		return esc(this.listed(text));
	}
	/** For what was opened on purpose. */
	inFull(text: unknown): string {
		const words = String(text ?? "");
		return this.hand.settings.mask === false ? words : opened(words);
	}
	at(moment: string): string {
		const [day, time] = [moment.slice(0, 10), moment.slice(11, 16)];
		return day === today() ? time : this.t("atDay", short(day), time);
	}
	/** A day as people say it. */
	day(day: string): string {
		const n = gap(today(), day);
		return n === 0 ? this.t("today") : n === 1 ? this.t("tomorrow") : short(day);
	}
	due(day: string): string {
		const late = gap(today(), day) < 0;
		return `<span class="${late ? "late" : ""}">${late ? this.t("was", this.day(day)) : this.day(day)}</span>`;
	}

	// ---------- plants and asks ----------
	plant(id: string | null | undefined): Plant | undefined {
		return id == null ? undefined : this.world.plantOf.get(id);
	}
	fieldName(id: string): string {
		return this.world.fieldOf.get(id)?.name ?? this.t("noField");
	}
	plantsIn(field: string): readonly Plant[] {
		return this.world.inField.get(field) ?? [];
	}
	/** Closed: they picked what settles it. A question or a part done stays; "later" hides it for some days. */
	isOpen(ask: Report): boolean {
		return isOpen(ask, this.hand.said[ask.id]);
	}
	openAsks(plant: string): Report[] {
		return (this.world.asksOf.get(plant) ?? []).filter((ask) => this.isOpen(ask));
	}
	/** Back after its days, never later than the day before its last. */
	wakes(from: string, by: string | undefined): string {
		return [add(from, LATER_DAYS), ...(by === undefined ? [] : [add(by, -1)])].sort()[0]!;
	}
	/** The day it comes to the front; `null` when nothing presses. HC Home counts by the same. */
	start(ask: Report): string | null {
		const said = this.hand.said[ask.id];
		// Put off, it comes back even where nothing pressed.
		return said?.option === DO.later && !ask.by && !ask.stalls ? this.wakes(said.at.slice(0, 10), undefined) : starts(ask, said);
	}
	snoozed(ask: Report): boolean {
		return this.hand.said[ask.id]?.option === DO.later && (this.start(ask) ?? "") > today();
	}
	when(ask: Report): "now" | "later" | "calm" {
		const start = this.start(ask);
		return (start ?? "") > today() ? "later" : !ask.by && !ask.stalls ? "calm" : "now";
	}
	waits(): Report[] {
		return this.world.asks.filter((ask) => this.isOpen(ask)).sort((a, b) => (a.by ?? "9").localeCompare(b.by ?? "9"));
	}
	nowWaits(): Report[] {
		return this.waits().filter((ask) => this.when(ask) === "now");
	}
	waitsIn(field: string): number {
		return this.nowWaits().filter((ask) => this.plant(this.plantOfAsk(ask))?.area === field).length;
	}
	plantOfAsk(ask: Report): string | undefined {
		return ask.items.find((id) => this.world.plantOf.has(id));
	}
	isDone(id: string): boolean {
		const done = this.hand.done[id];
		return done !== undefined && done.back !== true;
	}
	shown(plant: Plant): Shown {
		if (this.isDone(plant.id)) return "done";
		const asks = this.openAsks(plant.id);
		return asks.length === 0 ? plant.state : asks.some((ask) => this.when(ask) === "now") ? "you" : "yet";
	}
	isQuiet(plant: Plant): boolean {
		return plant.last !== undefined && gap(plant.last, today()) > QUIET_DAYS;
	}
	/** The day that counts: an ask's, else its own. */
	dayOf(plant: Plant): string | null {
		return this.openAsks(plant.id).flatMap((ask) => ask.by ?? []).sort()[0] ?? (plant.state === "stop" ? null : (plant.due ?? null));
	}
	lastIn(field: string): string {
		return this.plantsIn(field).reduce((last, plant) => ((plant.last ?? "") > last ? plant.last! : last), "");
	}
	/** The person's words stand over the agents' until the facts say the same. */
	edited(plant: Plant, field: Edited) {
		const edit = this.hand.edit[`${plant.id}|${field}`];
		return edit !== undefined && edit.text !== (plant[field] ?? "") ? edit : null;
	}
	say(plant: Plant, field: Edited): string {
		return this.edited(plant, field)?.text ?? plant[field] ?? "";
	}

	// ---------- new since they looked ----------
	seenAt(): string {
		return local(this.hand.seen.me) || "9999";
	}
	isFresh(plant: Plant): boolean {
		return (plant.changed ?? "") > this.seenAt() || (plant.born ?? "") > this.seenAt();
	}
	isNew(entry: Report): boolean {
		return entry.at > this.seenAt();
	}
	newCount(): number {
		const { logs, entries } = this.world;
		return new Set(logs.filter((log) => log.at > this.seenAt()).map((log) => log.target)).size + entries.filter((entry) => this.isNew(entry)).length;
	}

	// ---------- judgement ----------
	/** What the facts propose, 1 to 3, and why. */
	proposed(plant: Plant, what: Judged): readonly [number, string] | null {
		if (what === "urgent") {
			const day = this.dayOf(plant);
			if (day === null) return null;
			const n = gap(today(), day);
			return [n <= 3 ? 3 : n <= 14 ? 2 : 1, this.t(n < 0 ? "itsDayWas" : "hasDay", short(day))];
		}
		if (what === "value") return plant.first === undefined ? null : [3, this.t("ruleFirst", short(plant.first))];
		if (what === "want") return plant.theme ? [3, this.t("yourTheme")] : null;
		return plant.minutes === undefined ? null : [plant.minutes <= 30 ? 1 : 2, this.t("askMinutes", plant.minutes)];
	}

	// ---------- One Mile ----------
	/** At most three roads. One that ends may be finished: its place is then free, or given to a plant. */
	roads(): readonly Road[] {
		const { slots } = this.world;
		const { place } = this.hand;
		const given = this.plant(place);
		return slots.map((slot): Road => {
			if (!slot.ends || (place !== "free" && given === undefined)) return slot;
			if (given === undefined) return { id: "free", name: this.t("freePlace"), words: "", free: true, strands: [] };
			return { id: `it:${given.id}`, name: this.say(given, "title"), words: given.purpose ?? "", strands: [[this.t("itself"), [given.id]]], given: true };
		});
	}
	roadColor(id: string): string {
		const n = this.world.slots.findIndex((slot) => slot.id === id);
		return `var(--road${n < 0 ? 2 : Math.min(2, n)})`;
	}
	roadName(id: string): string {
		return this.roads().find((road) => road.id === id)?.name ?? this.world.slots.find((slot) => slot.id === id)?.name ?? "";
	}
	planTitle(plan: Plan): string {
		if (plan.item !== undefined) return this.plant(plan.item)?.title ?? this.t("plantGone");
		return this.hand.steps[`${plan.lane}:${monday(plan.day)}`] || this.roadName(plan.lane ?? "");
	}
	plansOn(day: string): Plan[] {
		return Object.values(this.hand.plan).filter((plan) => plan.day === day).sort((a, b) => (a.at ?? -1) - (b.at ?? -1));
	}
	sourceName(id: string): string {
		return id === "other" ? this.t("notSorted") : id === "chief" ? this.t("chiefMixed") : (this.world.fieldOf.get(id)?.name ?? id);
	}
	/** Where time went on these days: the roads, and the rest. */
	traces(on: readonly string[]) {
		const road: Record<string, number> = {};
		const rest: Record<string, number> = {};
		for (const day of on)
			for (const [from, n] of Object.entries(this.world.traces[day] ?? {})) {
				const to = from.startsWith("s:") ? from.slice(2) : this.hand.belongs[from];
				if (to === undefined) rest[from] = (rest[from] ?? 0) + n;
				else road[to] = (road[to] ?? 0) + n;
			}
		const sum = (part: Record<string, number>) => Object.values(part).reduce((a, b) => a + b, 0);
		return { road, rest, inRest: sum(rest), all: sum(rest) + sum(road) };
	}
	hasTraces(): boolean {
		return Object.keys(this.world.traces).length > 0;
	}

	// ---------- days ----------
	/** Everything that has a day. An ask and its plant's own day are shown once. */
	dated(): ReadonlyMap<string, readonly Dated[]> {
		if (this.#dated !== undefined) return this.#dated;
		const all = new Map<string, Dated[]>();
		const put = (day: string, one: Dated) => all.set(day, [...(all.get(day) ?? []), one]);
		const told = new Set<string>();
		for (const ask of this.waits()) {
			const id = this.plantOfAsk(ask);
			if (ask.by === undefined || id === undefined) continue;
			put(ask.by, { id, ask: ask.id, title: ask.title, shown: this.when(ask) === "now" ? "you" : "yet" });
			for (const item of ask.items) told.add(item + ask.by);
		}
		for (const plant of this.world.plants) if (plant.due !== undefined && !told.has(plant.id + plant.due)) put(plant.due, { id: plant.id, title: plant.title, shown: plant.state });
		return (this.#dated = all);
	}
	/** The facts or the hand changed. */
	touched(): void {
		this.#dated = undefined;
	}

	// ---------- search ----------
	found(): readonly ({ field: Field } | { plant: Plant } | { report: Report })[] {
		const words = this.query.toLowerCase().split(/\s+/).filter(Boolean);
		if (words.length === 0) return [];
		const hit = (...texts: (string | undefined)[]) => {
			const text = texts.join(" ").toLowerCase();
			return words.every((word) => text.includes(word));
		};
		const rank = (plant: Plant) =>
			hit(plant.title) ? 0 : hit(plant.title, plant.purpose, plant.next, plant.id, plant.doubt, plant.source, this.fieldName(plant.area), ...this.openAsks(plant.id).map((ask) => ask.title), ...(plant.story ?? []).map((line) => line[1])) ? 1 : 2;
		return [
			...this.world.fields.filter((field) => hit(field.name, field.id)).map((field) => ({ field })),
			...this.world.plants.map((plant) => ({ plant, rank: rank(plant) })).filter((one) => one.rank < 2).sort((a, b) => a.rank - b.rank),
			...this.world.reports.filter((report) => hit(report.title, report.why, report.text, report.after)).map((report) => ({ report })),
		];
	}

	// ---------- what was not sent ----------
	drafts() {
		const { note, edit, done } = this.hand;
		return {
			notes: Object.values(note).filter((one) => one.sent === undefined).sort((a, b) => a.at.localeCompare(b.at)),
			changes: [
				...Object.entries(edit).filter(([, one]) => one.sent === undefined).map(([key]) => ["edit", key] as const),
				...Object.entries(done).filter(([, one]) => one.sent === undefined).map(([key]) => ["done", key] as const),
			],
		};
	}
	viewName(): string {
		return this.t(this.look.view);
	}
	now(): string {
		return new Date().toISOString();
	}
	week(day: string): string[] {
		return days(monday(day), 7);
	}
}
