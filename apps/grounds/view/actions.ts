// What the person can do, by the names the page's HTML gives (`data-a`). Each changes the look or the hand and draws.
import { DO, type Sending } from "../contract.ts";
import { add, clock, short, today } from "./days.ts";
import { type Edited, type Ground, type Judged, type ViewName } from "./ground.ts";
import type { Keeping, Screen } from "./keeping.ts";
import { stoneOn } from "./mile.ts";
import type { Report } from "./world.ts";

export type Bridge = {
	/** The person's own keys; `null` clears. */
	put(changes: Record<string, unknown>): Promise<void>;
	send(what: Sending): Promise<void>;
	/** Takes back a change of an agent's. */
	undo(rev: number): Promise<void>;
	/** Takes the invented example away. */
	clearSample(): Promise<void>;
	/** Shows, or hides, who keeps this Grounds. */
	whoKeeps(): void;
	openGarden(link: { session: string; garden: string }): void;
};
export type Around = Screen & {
	readonly main: HTMLElement;
	/** Where the view is scrolled to, by view; `turn` goes to another. */
	turn(view: ViewName): void;
	/** A key or a press that is done with a box leaves it first. */
	leave(): void;
	composing(): boolean;
	copy(text: string): boolean;
	/** Says that a day is wanted for what is carried. */
	carrying(): void;
	offer(text: string, does: string, what: string, button: string): void;
	wholeBox(): HTMLTextAreaElement | null;
	picked(): { id: string; quote: string } | null;
};
export type Actions = ReturnType<typeof actionsOf>;
const cutAt = (text: string, at: number) => [text.slice(0, at), text.slice(at + 1)] as const;
const split = (text: string) => cutAt(text, text.indexOf("|"));
const newId = (kind: string) => `${kind}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

export function actionsOf(g: Ground, keeping: Keeping, page: Around, bridge: Bridge) {
	const { t } = g;
	const { draw, news, toast } = page;
	const change = (say: string, does: () => void) => keeping.change(say, does);
	const show = (id: string) => {
		const plant = g.plant(id);
		if (plant === undefined) return false;
		Object.assign(g.look, { item: id, area: plant.area, peek: false });
		return true;
	};
	function pick(id: string, how: { deep?: boolean; stay?: boolean } = {}): void {
		const { look } = g;
		const same = look.item === id;
		if (!show(id)) return;
		look.deep = how.deep ?? (same && look.deep);
		look.panel = true;
		const day = g.dayOf(g.plant(id)!);
		if (look.view === "calendar" && !how.stay && day !== null) look.cal.day = day;
		g.over = null;
		draw();
	}
	/** Puts what is carried on a day. */
	function place(what: string, day: string, at?: number, lane?: string): void {
		g.carry = null;
		if (what.startsWith("plan:")) {
			const plan = g.hand.plan[what.slice(5)];
			if (plan === undefined) return draw();
			return change(t("movedTo", g.day(day)), () => {
				plan.day = day;
				if (at === undefined) delete plan.at;
				else Object.assign(plan, { at, len: plan.len ?? 60 });
			});
		}
		const id = newId("p");
		change(t("plannedFor", g.day(day) + (at === undefined ? "" : ` ${clock(at)}`)), () => {
			g.hand.plan[id] = { id, item: what, day, e: 1, ...(lane === undefined ? {} : { lane }), ...(at === undefined ? {} : { at, len: 60 }) };
		});
	}
	/** An answer, or a word on a report. The words stay in their box until they arrived. */
	async function tell(entry: Report | undefined, option: string | undefined, words: string, say = t("answerSent")): Promise<void> {
		if (entry === undefined || g.sending !== null) return;
		g.sending = entry.id;
		g.failed = null;
		const had = g.hand.ans[entry.id]?.text;
		draw();
		try {
			await keeping.save();
			await bridge.send({ kind: "answer", entry: entry.id, ...(option === undefined ? {} : { option }), words });
			g.sending = null;
			keeping.settle();
			keeping.quietly(() => {
				const mine = g.hand.ans[entry.id];
				if (mine?.text === had) delete g.hand.ans[entry.id];
				else if (mine !== undefined) delete mine.option;
				g.look.open[`again:${entry.id}`] = false;
			}, news);
			toast(say);
		} catch {
			g.sending = null;
			g.failed = entry.id;
			if (g.hand.ans[entry.id] === undefined) toast(t("notSentTry"));
			news();
		}
	}
	function saveNote(): void {
		const { writing } = g;
		if (writing === null) return;
		const id = writing.id ?? newId("n");
		g.writing = null;
		const title = writing.plant === null ? g.world.title : writing.plant.startsWith("f:") ? g.fieldName(writing.plant.slice(2)) : (g.plant(writing.plant)?.title ?? "");
		keeping.quietly(() => {
			delete g.hand.draft.note;
			g.hand.note[id] = { id, plant: writing.plant, title, view: writing.view, ...(writing.quote ? { quote: writing.quote } : {}), text: writing.text.trim(), at: writing.at ?? g.now() };
		}, () => {});
		g.sentSay = "";
	}
	const shift = (what: "cal" | "mile", n: number) => {
		const at = g.look[what];
		if (at.mode === "month") {
			const day = new Date(Date.UTC(+at.day.slice(0, 4), +at.day.slice(5, 7) - 1 + n, 1, 12));
			at.day = day.toISOString().slice(0, 10);
		} else at.day = add(at.day, n * (at.mode === "week" ? 7 : 1));
		draw();
	};
	const fail = async (does: () => Promise<void>, say: string, failed: string) => {
		try {
			await does();
			toast(say);
		} catch {
			toast(failed);
		}
	};

	const DOES = {
		// ---------- where they look ----------
		view: (view: string) => {
			const { look } = g;
			page.turn(view as ViewName);
			look.peek = g.narrow;
			look.panel = look.item !== null;
			if (view === "outline" && look.area !== null && look.item === null) look.open[`a:${look.area}`] = true;
			const plant = g.plant(look.item);
			const day = plant === undefined ? null : g.dayOf(plant);
			if (view === "calendar" && day !== null) look.cal.day = day;
			if (view === "map" && g.keyed && look.area !== null) g.focus = `hex:${look.area}`;
			draw();
		},
		area: (id: string) => {
			const { look } = g;
			const again = look.area === id && look.item === null && look.view === "map";
			Object.assign(look, { item: null, deep: false, area: again ? null : id, peek: false });
			g.over = null;
			if (look.view === "outline") {
				look.open[`a:${id}`] = true;
				g.focus = `ol:a:${id}`;
			}
			if (g.keyed && look.view === "map") g.focus = `hex:${id}`;
			draw();
		},
		mini: () => (g.narrow ? DOES.view("map") : undefined),
		item: (id: string) => pick(id, { stay: true }),
		jump: (id: string) => pick(id, { deep: true }),
		deep: () => {
			g.look.deep = !g.look.deep;
			draw();
		},
		/** One step back: what lies on top goes first. */
		back: () => {
			const { look } = g;
			if (g.over !== null) {
				g.over = null;
				g.query = "";
			} else if (g.carry !== null) {
				g.carry = null;
				toast("");
			} else if (g.stepEdit !== null && look.view === "mile") {
				g.stepEdit = g.stepText = null;
				keeping.hold();
			} else if (look.item !== null && look.deep) look.deep = false;
			else if (look.item !== null) {
				const id = look.item;
				look.item = null;
				if (look.view === "outline" || look.view === "record") {
					if (look.panel) look.panel = false;
					else look.open[`i:${id}`] = false;
					if (g.keyed) g.focus = `ol:i:${id}`;
				} else if (g.keyed) g.focus = `item:${id}`;
			} else if (look.area !== null) {
				const id = look.area;
				look.area = null;
				if (look.view === "outline") {
					look.open[`a:${id}`] = false;
					g.focus = `ol:a:${id}`;
				}
			} else return;
			draw();
		},
		/** Closes the panel, whole. */
		shut: () => {
			const { look } = g;
			Object.assign(look, { panel: false, item: null, deep: false });
			if (look.view === "map") look.area = null;
			draw();
		},
		entry: (id: string) => {
			const entry = g.world.entryOf.get(id);
			const { look } = g;
			if (entry === undefined) return;
			g.over = null;
			g.query = "";
			for (const name of ["decided", "done", "found", "said", "log", "told"]) look.open[`r:${name}`] = name === entry.kind;
			look.open["r:lone"] = true;
			look.open[`e:${id}`] = true;
			Object.assign(look, { panel: false, item: null, view: "record" });
			g.focus = `toggle:e:${id}`;
			g.stepping = true;
			draw();
		},
		ask: (id: string) => {
			const ask = g.world.entryOf.get(id);
			const plant = ask === undefined ? undefined : g.plantOfAsk(ask);
			g.look.ask = id;
			if (plant === undefined) DOES.entry(id);
			else pick(plant, { deep: true, stay: true });
		},
		next: () => {
			const waits = g.nowWaits();
			const at = waits.findIndex((ask) => ask.id === g.look.ask);
			const ask = waits[(at + 1) % (waits.length || 1)];
			if (ask === undefined) toast(t("noAsks"));
			else DOES.ask(ask.id);
		},
		find: () => {
			g.over = "find";
			g.query = "";
			g.hit = 0;
			draw();
		},
		keys: () => {
			g.over = g.over === "keys" ? null : "keys";
			draw();
		},
		"who-keeps": () => {
			if (g.over !== null) g.over = null;
			bridge.whoKeeps();
			draw();
		},
		undo: () => keeping.undo(),
		ol: (row: string) => {
			const { look } = g;
			const [kind, id] = cutAt(row, 1);
			const open = (look.open[row] = !look.open[row]);
			if (kind === "i") {
				Object.assign(look, { panel: false, item: open ? id : null, area: g.plant(id)?.area ?? null, deep: false });
				if (look.old?.id === id) look.old = null;
			} else if (kind === "a") Object.assign(look, { area: open ? id : null, item: null });
			g.focus = `ol:${row}`;
			draw();
		},
		toggle: (id: string) => {
			g.look.open[id] = !g.look.open[id];
			draw();
		},
		fold: (what: string) => {
			const [id, open] = cutAt(what, what.lastIndexOf("|"));
			g.look.open[id] = open !== "";
			draw();
		},
		level: (to: string | number) => {
			const { look, world } = g;
			for (const { id } of world.fields) look.open[`a:${id}`] = look.open[`s:${id}`] = +to > 0;
			for (const { id } of world.plants) look.open[`i:${id}`] = +to > 1;
			if (+to < 2) look.item = null;
			draw();
		},
		log: (what?: string) => {
			const { look } = g;
			look.log = look.log !== null && (what === undefined || look.log === what) ? null : (what ?? "all");
			draw();
		},
		seen: () => {
			if (g.look.log === "fresh") g.look.log = null;
			keeping.quietly(() => (g.hand.seen.me = g.now()));
		},
		hist: (id: string) => {
			const { look } = g;
			if (look.view !== "outline" && look.item !== id) look.item = id;
			const open = (look.open[`h:${id}`] = !look.open[`h:${id}`]);
			if (!open) look.old = null;
			draw();
		},
		old: (what: string) => {
			const { look } = g;
			const [id, n] = split(what);
			look.old = look.old?.id === id && look.old.n === +n ? null : { id, n: +n };
			if (look.view === "outline") look.open[`i:${id}`] = true;
			draw();
		},
		"dump-of": (id: string) => {
			const { look } = g;
			look.dump = look.view === "record" && look.dump === id ? null : id;
			look.open["r:said"] = true;
			look.hush = id;
			if (look.view === "record") draw();
			else DOES.view("record");
		},
		basket: () => {
			g.look.basket = !g.look.basket;
			g.sentSay = "";
			draw();
		},

		// ---------- notes and edits ----------
		note: (plant: string | null, quote = "") => {
			page.leave();
			if (g.writing !== null && g.writing.plant === plant && quote === "") {
				if (g.writing.text.trim()) return DOES["note-save"]();
				g.writing = null;
				return draw();
			}
			if (g.writing?.text.trim()) saveNote();
			g.writing = { plant, quote, text: "", view: g.viewName() };
			g.look.peek = false;
			g.focus = "write";
			draw();
		},
		"note-save": () => {
			const { writing } = g;
			if (!writing?.text.trim()) return;
			page.leave();
			saveNote();
			if (g.look.view === "outline" && writing.plant !== null) g.focus = `ol:${writing.plant.startsWith("f:") ? `a:${writing.plant.slice(2)}` : `i:${writing.plant}`}`;
			draw();
		},
		"note-cancel": () => {
			page.leave();
			g.writing = null;
			keeping.hold();
			draw();
		},
		"note-edit": (id: string) => {
			const note = g.hand.note[id];
			if (note === undefined) return;
			g.writing = { id, plant: note.plant, text: note.text, view: note.view, at: note.at, ...(note.quote ? { quote: note.quote } : {}) };
			g.focus = "write";
			draw();
		},
		"note-drop": (id: string) =>
			change(t("noteRemoved"), () => {
				delete g.hand.note[id];
				if (g.writing?.id === id) g.writing = null;
			}),
		withdraw: (id: string) => fail(() => bridge.send({ kind: "withdraw", note: id }), t("withdrawn"), t("notWithdrawn")),
		"sel-note": () => {
			const picked = page.picked();
			if (picked !== null) DOES.note(picked.id, picked.quote);
		},
		done: (id: string) => {
			const { done } = g.hand;
			if (done[id]?.sent !== undefined && !done[id].back) return change(t("takenBackNotSent"), () => (done[id] = { at: g.now(), back: true }));
			change(t(done[id] === undefined ? "doneNotSent" : "notDone"), () => {
				if (done[id] === undefined) done[id] = { at: g.now() };
				else delete done[id];
			});
		},
		edit: (id: string) => {
			page.leave();
			if (g.editing === id) return DOES["edit-stop"]();
			if (g.editing !== null) DOES["edit-save"](g.editing);
			if (!show(id)) return;
			const plant = g.plant(id)!;
			const { look } = g;
			g.editing = id;
			g.editText = {};
			if (look.view === "outline" && !look.panel) {
				look.open[`a:${plant.area}`] = look.open[`i:${id}`] = true;
				if (plant.kind !== "project") look.open[`s:${plant.area}`] = true;
			}
			g.focus = "edit:next";
			draw();
		},
		"edit-stop": () => {
			page.leave();
			g.editing = null;
			g.editText = {};
			keeping.hold();
			draw();
		},
		"edit-save": (id: string | null) => {
			page.leave();
			const plant = g.plant(id);
			// Its plant is gone: drawing keeps the words as a note.
			if (plant === undefined) return draw();
			const texts = Object.entries(g.editText).filter(([name, text]) => text.trim() !== g.say(plant, name as Edited));
			g.editing = null;
			g.editText = {};
			keeping.hold();
			if (texts.length === 0) return draw();
			change(t("yoursNotSent"), () => {
				for (const [name, text] of texts) {
					const was = plant[name as Edited] ?? "";
					if (text.trim() === was) delete g.hand.edit[`${plant.id}|${name}`];
					else g.hand.edit[`${plant.id}|${name}`] = { title: plant.title, was, text: text.trim(), at: g.now() };
				}
			});
		},
		"edit-back": (id: string) => change(t("takenBack"), () => delete g.hand.edit[id]),
		"undo-change": (what: string) => {
			const [table, id] = what.split("::") as ["edit" | "done", string];
			change(t("takenBack"), () => delete (g.hand[table] as Record<string, unknown>)[id]);
		},

		// ---------- answers, and what goes to agents ----------
		"ans-pick": (what: string) => {
			const [id, option] = split(what);
			keeping.quietly(() => {
				const mine = (g.hand.ans[id] ??= {});
				mine.title = g.world.entryOf.get(id)?.title ?? id;
				if (mine.option !== option) mine.option = option;
				else if (mine.text) delete mine.option;
				else delete g.hand.ans[id];
			});
		},
		"ans-send": async (id: string) => {
			page.leave();
			const mine = g.hand.ans[id];
			const words = (mine?.text ?? "").trim();
			if (mine === undefined || (!mine.option && !words)) return;
			await tell(g.world.entryOf.get(id), mine.option, words);
		},
		"send-again": (id: string) => {
			const said = g.hand.said[id];
			return said === undefined ? undefined : tell(g.world.entryOf.get(id), said.option, said.words ?? "");
		},
		later: (id: string) => {
			const ask = g.world.entryOf.get(id);
			return tell(ask, DO.later, (g.hand.ans[id]?.text ?? "").trim(), t("comesBack", short(g.wakes(today(), ask?.by))));
		},
		dump: async () => {
			if (page.composing()) return;
			const text = g.whole.trim();
			if (!text || g.sending !== null) return;
			g.sending = "dump";
			g.failed = null;
			draw();
			const id = newId("d");
			const { item, area } = g.look;
			const viewing = { ...(area === null ? {} : { area }), ...(item === null ? {} : { item }) };
			try {
				await bridge.send({ kind: "dump", id, words: text, viewing });
				// What they typed while it went is the next one.
				const box = page.wholeBox();
				if (g.whole.trimStart().startsWith(text) && !page.composing()) {
					g.whole = g.whole.trimStart().slice(text.length).trimStart();
					if (box !== null) box.value = g.whole;
				}
				g.mineDump = id;
			} catch {
				g.failed = "dump";
			}
			g.sending = null;
			keeping.hold();
			news();
		},
		send: async () => {
			if (g.sending !== null) return;
			page.leave();
			if (g.writing?.text.trim()) saveNote();
			const { notes, changes } = g.drafts();
			if (notes.length + changes.length === 0) return toast(t("nothingToSend"));
			g.sending = "all";
			g.failed = null;
			draw();
			try {
				await keeping.save();
				await bridge.send({ kind: "notes", keys: [...notes.map((note) => `note:${note.id}`), ...changes.map(([kind, id]) => `${kind}:${id}`)] });
				keeping.settle();
				g.sentSay = t("sentSay", notes.length);
				g.look.basket = false;
			} catch {
				g.failed = "all";
			}
			g.sending = null;
			news();
		},
		ref: (what: string) => {
			const [, ref] = split(what);
			page.offer(t(page.copy(ref) ? "copiedRef" : "sourceIs", ref.slice(0, 40)), "open-ref", what, t("askToOpen"));
		},
		"open-ref": (what: string) => {
			const [item, ref] = split(what);
			return fail(() => bridge.send({ kind: "open", item, ref: ref.slice(0, 300) }), t("askedToOpen"), t("couldNotAsk"));
		},
		"copy-ref": (url: string) => toast(t(page.copy(url) ? "copied" : "couldNotCopy")),
		garden: (id: string) => {
			const link = g.plant(id)?.links?.garden;
			if (link !== undefined) bridge.openGarden(link);
		},
		"undo-change-of": (rev: string) => fail(() => bridge.undo(+rev), t("changeTakenBack"), t("changeStands")),
		"clear-sample": () => fail(() => bridge.clearSample(), t("sampleGone"), t("notKept")),

		// ---------- judging, planning ----------
		judge: (what: string, stays = false) => {
			const [id, name, n] = what.split("|") as [string, Judged, string];
			change(t("judgedAs", t(name), t("judged", name, +n)), () => {
				const all = (g.hand.judge[id] ??= {});
				if (!stays && all[name] === +n) delete all[name];
				else all[name] = +n;
			});
		},
		worth: (what: string) => {
			const [id, n] = split(what);
			change(t("kept"), () => {
				if (g.hand.worth[id] === +n) delete g.hand.worth[id];
				else g.hand.worth[id] = +n;
			});
		},
		belong: (id: string) => {
			const second = g.world.slots[1];
			if (second === undefined) return;
			const counted = g.hand.belongs[id] !== undefined;
			change(t(counted ? "putBack" : "kept"), () => {
				if (counted) delete g.hand.belongs[id];
				else g.hand.belongs[id] = second.id;
			});
		},
		carry: (id: string) => {
			const { look } = g;
			g.carry = id;
			if (look.view !== "mile" && look.view !== "calendar") {
				page.turn("calendar");
				look.cal.mode = g.narrow ? "month" : "week";
			}
			if (look.view === "calendar") look.cal.day = today();
			if (g.narrow) look.item = null;
			draw();
			page.carrying();
		},
		plan: (id: string) => {
			const plan = g.hand.plan[id];
			if (plan?.item !== undefined) return pick(plan.item, { stay: true });
			if (plan === undefined) return;
			page.turn("mile");
			Object.assign(g.look.mile, { day: plan.day, mode: "week" });
			draw();
		},
		day: (day: string) => {
			Object.assign(g.look.cal, { day, mode: "day" });
			draw();
		},
		"to-day": (day: string) => {
			page.turn("calendar");
			DOES.day(day);
		},
		step: (what: string) => {
			const [view, n] = split(what);
			shift(view as "cal" | "mile", +n);
		},
		today: (view: string) => {
			g.look[view as "cal" | "mile"].day = today();
			draw();
		},
		mode: (what: string) => {
			const [view, mode] = split(what);
			g.look[view as "cal"].mode = mode as "week";
			draw();
		},
		week: (day: string) => {
			Object.assign(g.look.mile, { day, mode: "week" });
			draw();
		},
		/** A step ahead: light, deep, none. */
		stone: (what: string) => {
			const [road, day] = split(what);
			const step = stoneOn(g, road, day);
			g.look.mile.lane = Math.max(0, g.roads().findIndex((one) => one.id === road));
			change(t(step === undefined ? "aLightStep" : step.e === 1 ? "aDeepStep" : "noStepNow"), () => {
				if (step === undefined) {
					const id = newId("p");
					g.hand.plan[id] = { id, lane: road, day, e: 1 };
				} else if (step.e === 1) step.e = 2;
				else delete g.hand.plan[step.id];
			});
		},
		did: (what: string) => {
			const id = what.replace("|", ":");
			const did = g.hand.did[id] !== undefined;
			change(t(did ? "takenBack" : "youDidKept"), () => {
				if (did) delete g.hand.did[id];
				else g.hand.did[id] = 1;
			});
		},
		"step-edit": (id: string) => {
			if (g.stepEdit !== id) g.stepText = null;
			g.stepEdit = id;
			g.focus = "stepin";
			draw();
		},
		"step-alt": (road: string) => {
			g.alt[road] = (g.alt[road] ?? 0) + 1;
			draw();
		},
		"step-take": (what: string) => {
			const [id, text] = split(what);
			change(t("weekStep"), () => (g.hand.steps[id] = text));
		},
		free: () => change(t("placeFree"), () => (g.hand.place = "free")),
		unfree: () => change(t("placeBack"), () => (g.hand.place = null)),
		give: (id: string) => change(t("placeGiven"), () => (g.hand.place = id)),
		quiet: (what: string) => {
			const [id, how] = split(what);
			change(t(how === "rest" ? "itRests" : "itStays"), () => (g.hand.quiet[id] = how));
		},
		mask: () => keeping.quietly(() => (g.hand.settings = { ...g.hand.settings, mask: g.hand.settings.mask === false })),
		reset: () => keeping.reset(),
	};
	const cycle = (id: string, name: Judged) => {
		const plant = g.plant(id);
		if (plant === undefined) return;
		const set = g.hand.judge[id]?.[name];
		const n = set === undefined ? (g.proposed(plant, name)?.[0] ?? 1) : (set % 3) + 1;
		DOES.judge(`${id}|${name}|${n}`, true);
	};
	/** The step written on a road, when its box is left. */
	const saveStep = (box: HTMLInputElement) => {
		const id = box.dataset.step!;
		const text = box.value.trim();
		g.stepEdit = g.stepText = null;
		keeping.hold();
		// After the press that left the box.
		setTimeout(() => {
			if (text === (g.hand.steps[id] ?? "")) return draw();
			change(t(text ? "weekStep" : "stepCleared"), () => {
				if (text) g.hand.steps[id] = text;
				else delete g.hand.steps[id];
			});
		});
	};
	return { does: DOES, pick, place, shift, cycle, saveStep };
}
