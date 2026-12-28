// Keeps the person's hand: what they do goes to the server at once, what they type within the blink of a save, and
// nothing typed is lost to a change that arrives meanwhile, a refused save, a reload, or a plant that is gone.
import { type Flat, changed, changesOf, copy, emptyHand, flat, handOf, isOwn, isWords } from "./hand.ts";
import type { Ground } from "./ground.ts";
import { fieldTitle } from "./pieces.ts";

const TYPING_MS = 400;
const UNDOS = 60;

export type Screen = {
	draw(): void;
	/** Draws for something the person did not do: never a box they write in. */
	news(): void;
	toast(text: string, undo?: boolean): void;
};

export class Keeping {
	readonly #g: Ground;
	readonly #screen: Screen;
	readonly #put: (changes: Flat) => Promise<void>;
	/** What the server has, as far as this page knows. */
	#base: Flat = {};
	/** Saves on their way: what arrives before their answer does not know them yet. */
	#flying: Flat[] = [];
	#past: Flat[] = [];
	#timer: ReturnType<typeof setTimeout> | undefined;
	#heard = false;
	/** No Field stood here yet. */
	#first = true;

	constructor(g: Ground, screen: Screen, put: (changes: Flat) => Promise<void>) {
		this.#g = g;
		this.#screen = screen;
		this.#put = put;
	}

	/** The hand as the server has it now. Answers whether anything here changed. */
	heard(heard: Readonly<Flat>): boolean {
		const hand = this.#flying.reduce<Flat>((all, changes) => changed(all, changes), copy(heard) as Flat);
		const now = flat(this.#g.hand);
		const typed = Object.fromEntries(Object.entries(changesOf(this.#base, now)).filter(([key]) => isOwn(key)));
		const next = changed(hand, typed);
		this.#base = hand;
		const differs = Object.keys(changesOf(now, next)).length > 0;
		if (differs) this.#take(next);
		const { whole } = this.#g.hand.draft;
		if (!this.#heard && whole !== undefined && this.#g.whole === "") this.#g.whole = whole.text;
		this.#heard = true;
		if (this.#first && !this.#g.world.empty) {
			this.#first = false;
			this.#begun();
		}
		return differs;
	}
	#take(all: Flat): void {
		this.#g.hand = handOf(all);
		this.#g.touched();
	}

	save(): Promise<void> {
		clearTimeout(this.#timer);
		this.#timer = undefined;
		const now = flat(this.#g.hand);
		const changes = Object.fromEntries(Object.entries(changesOf(this.#base, now)).filter(([key]) => isOwn(key)));
		if (Object.keys(changes).length === 0 || !this.#g.writes) return Promise.resolve();
		this.#base = changed(this.#base, changes);
		const sent = copy(changes);
		this.#flying.push(sent);
		const landed = () => (this.#flying = this.#flying.filter((one) => one !== sent));
		return this.#put(changes).then(() => void landed(), () => {
			landed();
			const words = Object.fromEntries(Object.entries(changes).filter(([key, value]) => value !== null && isWords(key)));
			if (Object.keys(words).length > 0) this.#take(changed(flat(this.#g.hand), words));
			// The next save tries again what this one did not keep.
			this.#base = changed(this.#base, Object.fromEntries(Object.keys(changes).map((key) => [key, null])));
			this.#screen.toast(this.#g.t("notKept"));
			this.#screen.news();
		});
	}
	/** What is being typed: saved when they pause. */
	soon(): void {
		clearTimeout(this.#timer);
		this.#timer = setTimeout(() => void this.save(), TYPING_MS);
	}
	/** Before the page goes away. */
	flush(): void {
		if (this.#timer !== undefined) void this.save();
	}

	/** Something they did, that they can undo. */
	change(say: string, does: () => void): void {
		const before = flat(this.#g.hand);
		does();
		this.#past.push(changesOf(flat(this.#g.hand), before));
		if (this.#past.length > UNDOS) this.#past.shift();
		this.#g.touched();
		void this.save();
		this.#screen.toast(say, true);
		this.#screen.draw();
	}
	undo(): void {
		const last = this.#past.pop();
		if (last === undefined) return this.#screen.toast(this.#g.t("nothingToUndo"));
		this.#take(changed(flat(this.#g.hand), last));
		void this.save();
		this.#screen.toast(this.#g.t("undone"));
		this.#screen.draw();
	}
	/** Sent is sent: nothing before it can be undone. */
	settle(): void {
		this.#past = [];
	}
	quietly(does: () => void, draw = () => this.#screen.draw()): void {
		does();
		this.#g.touched();
		void this.save();
		draw();
	}

	/** Everything begun and not sent is kept as they type. */
	hold(): void {
		const g = this.#g;
		const { draft } = g.hand;
		if (g.whole.trim()) draft.whole = { text: g.whole };
		else delete draft.whole;
		if (g.writing?.text.trim()) draft.note = { ...g.writing };
		else delete draft.note;
		if (g.editing !== null && Object.keys(g.editText).length > 0) draft.edit = { id: g.editing, title: g.plant(g.editing)?.title ?? draft.edit?.title ?? g.editing, text: { ...g.editText } };
		else delete draft.edit;
		if (g.stepEdit !== null && g.stepText !== null) draft.step = { k: g.stepEdit, text: g.stepText };
		else delete draft.step;
		this.soon();
	}
	/** A page opened again starts with it. */
	#begun(): void {
		const g = this.#g;
		const { note, edit, step } = g.hand.draft;
		const show = (id: string | null) => {
			const plant = g.plant(id);
			if (plant !== undefined) Object.assign(g.look, { item: plant.id, area: plant.area });
		};
		if (note !== undefined && g.writing === null) {
			g.writing = { ...note };
			show(note.plant);
		}
		if (edit !== undefined && g.editing === null) {
			g.editing = edit.id;
			g.editText = { ...edit.text };
			show(edit.id);
		}
		if (step !== undefined && g.stepEdit === null) {
			g.stepEdit = step.k;
			g.stepText = step.text;
			Object.assign(g.look.mile, { mode: "week", day: step.k.slice(step.k.indexOf(":") + 1) });
		}
		// The first look marks nothing as new.
		if (g.hand.seen.me === undefined && g.writes) this.quietly(() => (g.hand.seen.me = g.now()), () => {});
	}

	/** Words whose plant or ask is gone become a note: they keep them, and may still send them. */
	rescue(): void {
		const g = this.#g;
		if (g.world.empty) return;
		const { hand, t } = g;
		let kept = 0;
		let touched = false;
		const keep = (from: string, title: string, quote: string, text: string) => {
			touched = true;
			if (text.trim() === "") return;
			let id = `gone-${from.replace(/\W+/g, "-")}`;
			if (hand.note[id] !== undefined) id += `-${Date.now().toString(36)}`;
			hand.note[id] = { id, plant: null, title, view: g.viewName(), quote, text: text.trim(), at: new Date().toISOString() };
			kept++;
		};
		const name = (field: string) => fieldTitle(g, field);
		if (g.editing !== null && g.plant(g.editing) === undefined) {
			const title = hand.draft.edit?.title ?? g.editing;
			for (const [field, text] of Object.entries(g.editText)) keep(`${g.editing}-${field}`, title, `${title}: ${name(field)}`, text);
			g.editing = null;
			g.editText = {};
			delete hand.draft.edit;
			touched = true;
		}
		for (const [id, edit] of Object.entries(hand.edit)) {
			const [plant, field] = id.split("|") as [string, string];
			if (edit.sent !== undefined || g.plant(plant) !== undefined) continue;
			keep(`${plant}-${field}`, edit.title ?? plant, `${edit.title ?? plant}: ${name(field)}`, edit.text);
			delete hand.edit[id];
		}
		for (const [id, mine] of Object.entries(hand.ans)) {
			if (g.world.entryOf.has(id)) continue;
			keep(id, mine.title ?? id, (mine.title ?? id) + (mine.option ? `: ${mine.option}` : ""), mine.text ?? "");
			delete hand.ans[id];
		}
		if (!touched) return;
		void this.save();
		if (kept > 0) this.#screen.toast(t("rescued"));
	}

	/** Takes back what was not sent; what was sent, what they judged as seen and what they are writing stay. */
	reset(): void {
		this.change(this.#g.t("cleared"), () => {
			const g = this.#g;
			const { hand } = g;
			const went = <V extends { sent?: string }>(all: Record<string, V>) => Object.fromEntries(Object.entries(all).filter(([, one]) => one.sent !== undefined));
			g.hand = { ...emptyHand(), said: hand.said, sent: hand.sent, taken: hand.taken, seen: hand.seen, draft: hand.draft, settings: hand.settings, note: went(hand.note), edit: went(hand.edit), done: went(hand.done) };
		});
	}
}
