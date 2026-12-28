// The page itself: it draws the views into one frame and hears hands and keys. Drawn as HTML, not by React, because
// typing must survive every redraw: a box the person writes in is never replaced by news from outside, an input
// method's half-written word least of all.
import { type Actions, type Around, type Bridge, actionsOf } from "./actions.ts";
import { calendarView, timeAt } from "./calendar.ts";
import { add, days, firstOf, monday, today } from "./days.ts";
import { BASKET, basket, header, keysBox, results, searchBox, SKELETON, tabs, tipText } from "./frame.ts";
import { Ground, JUDGED, type T, type ViewName } from "./ground.ts";
import { emptyHand, type Flat } from "./hand.ts";
import { esc, press } from "./html.ts";
import { Keeping } from "./keeping.ts";
import { asksCard, fieldCard, grid, mapView } from "./map.ts";
import { mileView } from "./mile.ts";
import { level, outlineView } from "./outline.ts";
import { plantCard } from "./pieces.ts";
import { recordView } from "./record.ts";
import { worldOf } from "./world.ts";

const NARROW = 760;
const MIDDLE = 1180;
const TINY = 480;
const TABS_HIGH = 54;
const TOAST_MS = 5000;
const SETTLE_MS = 80;
const DRAG_PX = 7;
const PULL_PX = 70;
const QUOTE = 2000;
/** The input method's own keys, also the one that ends a composition in Safari. */
const IME_KEY = 229;

export type Page = {
	/** The state as the server has it. */
	show(facts: Readonly<Flat>, hand: Readonly<Flat>, writes: boolean): void;
	/** Sends these words to the chief of staff, as from the box. */
	tell(text: string): void;
	/** Opens a plant or an ask. */
	open(what: { item?: string; entry?: string }): void;
	close(): void;
};
type Box = HTMLTextAreaElement | HTMLInputElement;
const isBox = (element: Element | null): element is Box => element instanceof HTMLTextAreaElement || element instanceof HTMLInputElement;

export function pageIn(frame: HTMLElement, t: T, bridge: Bridge): Page {
	const root = document.createElement("div");
	root.className = "g-root";
	root.innerHTML = SKELETON;
	frame.append(root);
	const $ = <E extends HTMLElement = HTMLElement>(what: string) => root.querySelector<E>(what);
	const $$ = (what: string) => [...root.querySelectorAll<HTMLElement>(what)];
	const part = (name: string) => $(`.g-${name}`)!;
	const [app, head, main, card, dock, select, foot, over, tip, note, ghost] = ["app", "head", "main", "card", "basket", "sel", "tabs", "ov", "tip", "toast", "ghost"].map(part) as [HTMLElement, HTMLElement, HTMLElement, HTMLElement, HTMLElement, HTMLElement, HTMLElement, HTMLElement, HTMLElement, HTMLElement, HTMLElement];
	card.setAttribute("aria-label", t("selected"));
	foot.setAttribute("aria-label", t("views"));
	select.textContent = t("note");

	const g = new Ground(t, worldOf({}), emptyHand());
	const ends = new AbortController();
	const on = <K extends keyof HTMLElementEventMap>(kind: K, does: (event: HTMLElementEventMap[K]) => void, how: AddEventListenerOptions = {}) => root.addEventListener(kind, does, { ...how, signal: ends.signal });

	// ---------- drawing ----------
	/** News waited for a box to be left. */
	let stale = false;
	let behind = false;
	let down = false;
	let composing = false;
	let turned: ViewName | null = null;
	const scrolls: Partial<Record<ViewName, number>> = {};
	const scroller = () => (g.narrow ? app : main);
	const active = () => (root.contains(document.activeElement) ? (document.activeElement as HTMLElement) : null);
	const boxNow = () => {
		const element = active();
		return isBox(element) ? element : null;
	};
	/** The page's CSP takes no inline styles; set from here they pass. */
	const styled = (where: HTMLElement) => {
		for (const one of where.querySelectorAll<HTMLElement>("[data-css]")) one.style.cssText = one.dataset.css!;
	};
	const put = (where: HTMLElement, html: string): boolean => {
		const box = boxNow();
		if (box !== null && where.contains(box) && (behind || composing)) {
			stale = true;
			return false;
		}
		where.innerHTML = html;
		styled(where);
		return true;
	};
	const settle = () =>
		setTimeout(() => {
			if (stale && !down && !composing && boxNow() === null) draw();
		}, SETTLE_MS);
	const news = () => {
		behind = true;
		try {
			draw();
		} finally {
			behind = false;
		}
	};

	const VIEWS: Record<ViewName, (g: Ground) => string> = { map: mapView, outline: outlineView, calendar: calendarView, mile: mileView, record: recordView };
	/** The panel over a list or a narrow page: what is chosen, or nothing. */
	const isPanel = () => {
		const { view, item, area, panel } = g.look;
		if (view === "outline" || view === "record") return item !== null && panel;
		return g.narrow && (item !== null || (view === "map" && area !== null));
	};
	function cardHtml(panel: boolean): string {
		const { view, item, area } = g.look;
		if (!panel && (g.narrow || view === "outline" || view === "record")) return "";
		const plant = g.plant(item);
		const field = area === null ? undefined : g.world.fieldOf.get(area);
		return plant !== undefined ? plantCard(g, plant) : field !== undefined ? fieldCard(g, field) : asksCard(g);
	}
	const emptyHtml = () => `<div class="none0"><h2>${t("emptyTitle")}</h2><p>${t("emptySay")}</p></div>`;
	const sampleBar = () => (g.world.sample ? `<div class="sample" role="note"><span>${t("sampleSay")}</span><button class="btn" ${press("clear-sample")}>${t("sampleRemove")}</button></div>` : "");

	function draw(): void {
		if (boxNow() !== null && (behind || composing)) stale = true;
		else {
			keeping.rescue();
			stale = false;
		}
		const { look, world } = g;
		if (look.item !== null && g.plant(look.item) === undefined) Object.assign(look, { item: null, deep: false });
		if (look.area !== null && !world.fieldOf.has(look.area) && look.item === null) look.area = null;
		const was = active();
		const name = was?.dataset.f;
		const caret = was instanceof HTMLTextAreaElement ? ([was.selectionStart, was.selectionEnd, was.scrollTop] as const) : null;
		const at = scroller().scrollTop;
		const cardAt = card.scrollTop;
		const chosen = `${look.item},${look.area}`;
		const panel = isPanel();

		app.dataset.view = look.view;
		root.classList.toggle("carrying", g.carry !== null);
		root.classList.toggle("keys", g.over === "keys");
		put(head, header(g));
		put(main, sampleBar() + (world.empty ? emptyHtml() : VIEWS[look.view](g) + (g.narrow && look.view === "map" ? `<div class="under">${asksCard(g)}</div>` : "")));
		const sameCard = card.dataset.of === chosen;
		if (put(card, world.empty ? "" : cardHtml(panel))) card.dataset.of = chosen;
		card.className = `g-card${panel ? " sheet" : ""}${look.deep ? " full" : ""}${look.peek && panel && look.item !== null ? " peek" : ""}`;
		put(foot, tabs(g));
		drawBasket();
		if (turned !== null) scroller().scrollTop = scrolls[turned] ?? 0;
		else scroller().scrollTop = at;
		turned = null;
		card.scrollTop = sameCard ? cardAt : 0;
		fitPanel(panel);
		focusAgain(name, caret);
		drawOver();
		showTip(null);
	}
	/** On a narrow map the panel starts below the pressed tile, so the tile stays in sight. */
	function fitPanel(panel: boolean): void {
		const tile = panel && g.narrow && g.look.view === "map" && !g.look.deep && !g.look.peek ? $(".hex[aria-pressed=true]") : null;
		if (tile === null) {
			card.style.maxHeight = "";
			return;
		}
		const frameBox = root.getBoundingClientRect();
		const tileEnd = tile.getBoundingClientRect().bottom - frameBox.top;
		const mapEnd = $(".map")!.getBoundingClientRect().bottom - frameBox.top;
		const bottom = frameBox.height - TABS_HIGH - dock.offsetHeight;
		const from = bottom - mapEnd > 220 ? Math.max(mapEnd, tileEnd) : tileEnd;
		card.style.maxHeight = `${Math.max(150, Math.min(frameBox.height / 2, bottom - from - 6))}px`;
	}
	function focusAgain(name: string | undefined, caret: readonly [number, number, number] | null): void {
		const wanted = boxNow() === null ? (g.focus ?? name) : undefined;
		const element = wanted === undefined || g.over !== null ? null : $(`[data-f="${CSS.escape(wanted)}"]`);
		if (element !== null) {
			element.focus({ preventScroll: true });
			if (element instanceof HTMLTextAreaElement) {
				if (g.focus !== null) element.setSelectionRange(element.value.length, element.value.length);
				else if (caret !== null) {
					element.setSelectionRange(caret[0], caret[1]);
					element.scrollTop = caret[2];
				}
			}
			if (g.focus !== null && g.stepping) (element.closest(".o") ?? element).scrollIntoView({ block: "nearest" });
		}
		g.stepping = false;
		g.focus = null;
	}
	const wholeBox = () => $<HTMLTextAreaElement>("[data-whole]");
	/** The box to say anything in stays the same element for as long as the page is open. */
	function drawBasket(): void {
		dock.hidden = !g.writes;
		root.classList.toggle("bk", g.writes);
		if (wholeBox() === null) dock.innerHTML = BASKET(g);
		$(".g-bkt")!.innerHTML = basket(g);
		const box = wholeBox()!;
		if (box.value !== g.whole && box !== boxNow()) box.value = g.whole;
		const send = dock.querySelector<HTMLButtonElement>('[data-a="dump"]')!;
		send.hidden = !g.whole.trim();
		send.disabled = g.sending !== null;
		send.textContent = t(g.sending === "dump" ? "sending" : "send");
		root.style.setProperty("--bk", `${dock.offsetHeight}px`);
	}
	function drawOver(): void {
		over.hidden = g.over === null;
		if (g.over === null) over.innerHTML = "";
		else if (g.over === "find") {
			if ($("[data-q]") === null) {
				over.innerHTML = searchBox(g);
				$<HTMLInputElement>("[data-q]")!.focus({ preventScroll: true });
			}
			drawResults();
		} else {
			over.innerHTML = keysBox(g);
			$(".box")!.focus({ preventScroll: true });
		}
	}
	const drawResults = () => put(part("res"), results(g));

	// ---------- a line at the foot, a tip at a thing ----------
	let toasts: ReturnType<typeof setTimeout> | undefined;
	const say = (html: string) => {
		note.hidden = false;
		note.innerHTML = html;
	};
	const carryName = () => {
		const { carry } = g;
		const plan = carry?.startsWith("plan:") ? g.hand.plan[carry.slice(5)] : undefined;
		return g.listed(plan === undefined ? g.plant(carry)?.title : g.planTitle(plan));
	};
	const carrying = () => say(`<span>${t("chooseDay", esc(carryName()))}</span><button ${press("back")}>${t("cancel")}</button>`);
	const toast = (text: string, undo = false) => {
		clearTimeout(toasts);
		if (text === "") {
			note.hidden = true;
			return;
		}
		say(`<span>${esc(text)}</span>${undo ? `<button ${press("undo")}>${t("undo")}</button>` : ""}`);
		toasts = setTimeout(() => (g.carry === null ? (note.hidden = true) : carrying()), TOAST_MS);
	};
	const showTip = (element: Element | null, what = "") => {
		const html = element === null ? "" : tipText(g, what);
		tip.hidden = html === "";
		if (element === null || html === "") return;
		tip.innerHTML = html;
		const [around, at, own] = [root, element, tip].map((one) => one.getBoundingClientRect()) as [DOMRect, DOMRect, DOMRect];
		const top = at.top - around.top;
		tip.style.left = `${Math.max(8, Math.min(around.width - own.width - 8, at.left - around.left + at.width / 2 - own.width / 2))}px`;
		tip.style.top = `${top - own.height - 8 > 60 ? top - own.height - 8 : Math.min(around.height - own.height - 8, at.bottom - around.top + 8)}px`;
	};

	/** Words they select in a plant get a Note button. */
	let picked: { id: string; quote: string } | null = null;
	const selected = () => {
		const selection = getSelection();
		const quote = selection?.toString().replace(/\s+/g, " ").trim() ?? "";
		const range = selection !== null && selection.rangeCount > 0 ? selection.getRangeAt(0) : null;
		const node = range?.commonAncestorContainer;
		const holder = (node instanceof Element ? node : node?.parentElement)?.closest<HTMLElement>("[data-card]");
		if (quote === "" || !range || !holder || !root.contains(holder) || boxNow() !== null || !g.writes) {
			select.hidden = true;
			picked = null;
			return;
		}
		picked = { id: holder.dataset.card!, quote: quote.slice(0, QUOTE) };
		select.hidden = false;
		if (matchMedia("(hover:none)").matches) return;
		const [at, around] = [range.getBoundingClientRect(), root.getBoundingClientRect()];
		select.style.left = `${Math.max(8, Math.min(around.width - 90, at.left - around.left))}px`;
		select.style.top = `${Math.min(around.height - 50, at.bottom - around.top + 6)}px`;
	};
	document.addEventListener("selectionchange", selected, { signal: ends.signal });

	const copyText = (text: string) => {
		const box = document.createElement("textarea");
		box.value = text;
		root.append(box);
		box.select();
		let done = false;
		try {
			// The clipboard's own interface is not there without a secure address.
			done = document.execCommand("copy");
		} catch {}
		box.remove();
		return done;
	};
	const page: Around = {
		main, draw, news, toast, carrying, wholeBox,
		turn: (view) => {
			if (view !== g.look.view) {
				scrolls[g.look.view] = scroller().scrollTop;
				turned = view;
			}
			g.look.view = view;
		},
		leave: () => boxNow()?.blur(),
		composing: () => composing,
		copy: copyText,
		offer: (text, does, what, button) => {
			toast(text);
			note.innerHTML = `<span>${esc(text)}</span><button ${press(does, what)}>${button}</button>`;
		},
		picked: () => {
			const now = picked;
			getSelection()?.removeAllRanges();
			select.hidden = true;
			return now;
		},
	};
	const keeping = new Keeping(g, page, (changes) => bridge.put(changes));
	const { does, pick, place, shift, cycle, saveStep }: Actions = actionsOf(g, keeping, page, bridge);
	const run = (name: string, what?: string) => {
		const action = (does as unknown as Record<string, (what?: string) => unknown>)[name];
		// What only a writer may do is not offered; a press that slips through says so.
		if (!g.writes && WRITES.has(name)) return toast(t("onlyRead"));
		return action?.(what);
	};

	// ---------- hands ----------
	let dragging: { id: string; x: number; y: number } | null = null;
	let noClick = false;
	const element = (event: Event) => event.target as HTMLElement;
	on("click", (event) => {
		const target = element(event);
		if (noClick) {
			noClick = false;
			event.preventDefault();
			return;
		}
		if (target === over) return does.back();
		const button = target.closest<HTMLElement>("[data-a]");
		const day = target.closest<HTMLElement>("[data-day]");
		if (g.carry !== null && day !== null && main.contains(day)) return place(g.carry, day.dataset.day!, timeAt(day, event.clientY), day.dataset.lane);
		if (event.detail > 0) g.keyed = false;
		// A press beside the panel closes it.
		if (button === null && g.carry === null && card.classList.contains("sheet") && target.closest(".g-card,.g-basket,.g-sel,.g-toast,textarea,input,summary,label") === null && !getSelection()?.toString()) return does.shut();
		if (g.look.peek && target.closest(".g-card.peek") !== null && button?.dataset.a !== "back") {
			g.look.peek = false;
			return draw();
		}
		if (button === null) return;
		const seat = target.closest<HTMLElement>("[data-seat]");
		if (seat !== null) return does.item(seat.dataset.seat!);
		run(button.dataset.a!, button.dataset.v);
	});
	on("pointerdown", (event) => {
		down = true;
		const target = element(event);
		if (target.closest(".g-sel") !== null) event.preventDefault();
		noClick = false;
		if (event.pointerType === "touch" || event.button !== 0 || !g.writes) return;
		const from = target.closest<HTMLElement>("[data-drag]");
		if (from !== null) dragging = { id: from.dataset.drag!, x: event.clientX, y: event.clientY };
	}, { capture: true });
	const at = { capture: true, signal: ends.signal };
	addEventListener("pointermove", (event) => {
		if (dragging === null) return;
		if (ghost.hidden) {
			if (Math.hypot(event.clientX - dragging.x, event.clientY - dragging.y) < DRAG_PX) return;
			g.carry = dragging.id;
			ghost.textContent = carryName();
			ghost.hidden = false;
			root.classList.add("carrying");
			showTip(null);
			getSelection()?.removeAllRanges();
		}
		const around = root.getBoundingClientRect();
		ghost.style.left = `${event.clientX - around.left}px`;
		ghost.style.top = `${event.clientY - around.top}px`;
	}, at);
	const lifted = (event: PointerEvent) => {
		down = false;
		settle();
		if (dragging === null) return;
		dragging = null;
		if (ghost.hidden) return;
		ghost.hidden = true;
		noClick = true;
		setTimeout(() => (noClick = false), 50);
		const day = event.type === "pointercancel" ? null : document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>("[data-day]");
		const what = g.carry;
		g.carry = null;
		root.classList.remove("carrying");
		if (day && root.contains(day) && what !== null) place(what, day.dataset.day!, timeAt(day, event.clientY), day.dataset.lane);
	};
	addEventListener("pointerup", lifted, at);
	addEventListener("pointercancel", lifted, at);
	on("dragstart", (event) => event.preventDefault());
	on("pointerover", (event) => {
		if (dragging !== null || event.pointerType === "touch") return;
		const seat = element(event).closest<HTMLElement>("[data-seat]");
		const thing = seat ?? element(event).closest<HTMLElement>("[data-tip]");
		if (thing === null) return showTip(null);
		showTip(thing, seat === null ? thing.dataset.tip : `seat:${seat.dataset.seat}`);
	});
	on("focusin", (event) => {
		if (!g.keyed) return;
		const thing = element(event).closest<HTMLElement>("[data-tip]");
		showTip(thing, thing?.dataset.tip);
	});
	on("scroll", () => showTip(null), { capture: true });
	// A panel pulled down closes.
	let pull: number | null = null;
	on("touchstart", (event) => {
		const sheet = element(event).closest(".g-card.sheet");
		pull = sheet !== null && sheet.scrollTop <= 0 && element(event).closest("textarea") === null ? event.touches[0]!.clientY : null;
	}, { passive: true });
	on("touchend", (event) => {
		if (pull !== null && event.changedTouches[0]!.clientY - pull > PULL_PX) does.shut();
		pull = null;
	}, { passive: true });

	// ---------- writing ----------
	on("compositionstart", () => (composing = true), { capture: true });
	on("compositionend", () => {
		composing = false;
		settle();
	}, { capture: true });
	on("input", (event) => {
		const box = element(event);
		if (!isBox(box)) return;
		const { value } = box;
		const { q, write, whole, edit, step, ans } = box.dataset;
		if (q !== undefined) {
			g.query = value.trim();
			g.hit = 0;
			drawResults();
		} else if (write !== undefined && g.writing !== null) {
			const had = g.writing.text.trim() !== "";
			g.writing.text = value;
			keeping.hold();
			if (had !== (value.trim() !== "")) drawBasket();
		} else if (whole !== undefined) {
			const had = g.whole.trim() !== "";
			g.whole = value;
			keeping.hold();
			if (had !== (value.trim() !== "")) drawBasket();
		} else if (edit !== undefined) {
			g.editText[edit] = value;
			keeping.hold();
		} else if (step !== undefined) {
			g.stepText = value;
			keeping.hold();
		} else if (ans !== undefined) {
			const mine = (g.hand.ans[ans] ??= {});
			mine.text = value;
			mine.title = g.world.entryOf.get(ans)?.title ?? mine.title ?? ans;
			if (value === "" && !mine.option) delete g.hand.ans[ans];
			keeping.soon();
			const send = box.nextElementSibling?.querySelector<HTMLButtonElement>('[data-a="ans-send"]');
			if (send) send.hidden = value === "" && !mine.option;
		}
	});
	on("focusout", (event) => {
		const box = element(event);
		if (isBox(box) && box.dataset.step !== undefined && g.stepEdit !== null) saveStep(box as HTMLInputElement);
		settle();
	});
	for (const kind of ["pagehide", "blur"]) addEventListener(kind, () => keeping.flush(), { signal: ends.signal });
	on("toggle", (event) => {
		const fold = element(event) as HTMLDetailsElement;
		const id = fold.dataset.o;
		if (id === undefined || Boolean(g.look.open[id]) === fold.open) return;
		g.look.open[id] = fold.open;
		// A brief is drawn once it is opened.
		if (id.startsWith("d:b:")) draw();
	}, { capture: true });

	// ---------- keys ----------
	const go = (list: readonly HTMLElement[], n: number) => {
		if (list.length === 0) return;
		const from = list.indexOf(active()!);
		const to = list[from < 0 ? (n > 0 ? 0 : list.length - 1) : Math.max(0, Math.min(list.length - 1, from + n))]!;
		to.focus({ preventScroll: true });
		to.scrollIntoView({ block: "nearest" });
	};
	const seen = (what: string) => $$(what).filter((one) => one.offsetParent !== null);
	function arrows(key: string): void {
		g.stepping = true;
		const x = key === "ArrowRight" ? 1 : key === "ArrowLeft" ? -1 : 0;
		const y = key === "ArrowDown" ? 1 : key === "ArrowUp" ? -1 : 0;
		const { look, world } = g;
		const from = active();
		if (from !== null && card.contains(from)) {
			if (x === -1 && look.view === "map") {
				g.focus = `hex:${look.area}`;
				draw();
			} else if (y !== 0) go(seen(".g-card button, .g-card summary, .g-card textarea"), y);
			return;
		}
		if (look.view === "map") {
			const here = look.area === null ? undefined : world.fieldOf.get(look.area);
			if (here === undefined) {
				if (world.fields[0] !== undefined) does.area(world.fields[0].id);
				return;
			}
			const { at: spot } = grid(world.fields);
			const next = x !== 0
				? world.fields.find((one) => one.row === here.row && one.col === here.col + x)
				: world.fields.filter((one) => one.row === here.row + y).sort((a, b) => Math.abs(spot(a)[0] - spot(here)[0]) - Math.abs(spot(b)[0] - spot(here)[0]))[0];
			if (next === undefined) return;
			Object.assign(look, { item: null, area: null });
			does.area(next.id);
		} else if (look.view === "outline") {
			const row = from?.dataset.f?.startsWith("ol:") ? from.dataset.f.slice(3) : undefined;
			const n = row === undefined ? -1 : g.rows.indexOf(row);
			if (y !== 0) {
				if (from?.closest(".un")) return go(seen(".g-main .name, .g-main .card button, .g-main .card textarea"), y);
				g.focus = `ol:${g.rows[Math.max(0, Math.min(g.rows.length - 1, n < 0 ? 0 : n + y))]}`;
				draw();
			} else if (row !== undefined && n >= 0 && x !== 0) {
				if (Boolean(look.open[row]) !== x > 0) return does.ol(row);
				if (x > 0) return;
				const plant = row.startsWith("i:") ? g.plant(row.slice(2)) : undefined;
				const above = plant !== undefined ? `${plant.kind === "project" ? "a" : "s"}:${plant.area}` : row.startsWith("s:") ? `a:${row.slice(2)}` : null;
				if (above === null) return;
				g.focus = `ol:${above}`;
				draw();
			}
		} else if (look.view === "calendar") {
			const inMonth = look.cal.mode === "month";
			look.cal.day = add(look.cal.day, x + (inMonth ? 7 * y : 0));
			if (y !== 0 && !inMonth) go(seen(".g-main .chip"), y);
			else draw();
		} else if (look.view === "mile") alongRoads(from, x, y);
	}
	function alongRoads(from: HTMLElement | null, x: number, y: number): void {
		const { mile } = g.look;
		const roads = g.roads();
		if (roads.length === 0) return;
		const stands = from?.dataset.a === "stone" || from?.dataset.a === "did" ? (from.dataset.v!.split("|") as [string, string]) : null;
		let n = stands === null ? mile.lane : roads.findIndex((road) => road.id === stands[0]);
		let day = stands === null ? mile.day : stands[1];
		if (stands !== null) {
			day = add(day, x);
			n = Math.max(0, Math.min(roads.length - 1, n + y));
			if (roads[n]!.free) n--;
		}
		mile.lane = n;
		const inWeek = mile.mode === "week";
		const first = inWeek ? add(monday(mile.day), -7) : monday(firstOf(mile.day));
		if (inWeek ? !days(first, 14).includes(day) : $(`[data-day="${day}"][data-lane]`) === null) mile.day = day;
		const ahead = day > today() || (inWeek && day >= monday(mile.day));
		g.focus = `${ahead ? "stone" : "did"}:${roads[n]!.id}|${day}`;
		draw();
	}
	const outlineRow = (target: Element) => (g.look.view === "outline" ? target.closest<HTMLElement>("[data-row]")?.dataset.row : undefined);
	/** The plant a key is about: the row it was pressed on, else the chosen one. */
	const plantAt = (target: Element) => {
		const row = outlineRow(target);
		return (row?.startsWith("i:") ? g.plant(row.slice(2)) : undefined) ?? g.plant(g.look.item);
	};
	const withPlant = (target: Element, does: (id: string) => unknown) => {
		const plant = plantAt(target);
		return plant === undefined ? toast(t("choosePlant")) : does(plant.id);
	};
	const zoom = (n: 1 | -1) => {
		const { look } = g;
		if (look.view === "outline") return does.level(Math.max(0, Math.min(2, Math.max(0, level(g)) + n)));
		if (look.view === "calendar" || look.view === "mile") {
			const modes = look.view === "calendar" ? ["day", "week", "month"] : ["week", "month"];
			const what = look.view === "calendar" ? "cal" : "mile";
			return does.mode(`${what}|${modes[Math.max(0, Math.min(modes.length - 1, modes.indexOf(look[what].mode) - n))]}`);
		}
		if (look.item !== null && look.deep !== n > 0) does.deep();
	};
	const inDays = (does: (what: "cal" | "mile") => void) => {
		if (g.look.view === "calendar") does("cal");
		else if (g.look.view === "mile") does("mile");
	};
	const KEYS: Record<string, (target: HTMLElement) => unknown> = {
		m: () => does.view("map"),
		o: () => does.view("outline"),
		c: () => does.view("calendar"),
		t: () => does.view("mile"),
		r: () => does.view("record"),
		n: () => does.next(),
		"/": () => does.find(),
		"?": () => does.keys(),
		z: () => run("undo"),
		p: () => (g.look.item === null ? toast(t("choosePlant")) : run("carry", g.look.item)),
		a: (target) => {
			const row = outlineRow(target);
			const what = row !== undefined ? (row.startsWith("i:") ? row.slice(2) : `f:${row.slice(2)}`) : (g.look.item ?? (g.look.area === null ? null : `f:${g.look.area}`));
			if (what !== null) return run("note", what);
			KEYS.d!(target);
		},
		d: () => {
			g.focus = "whole";
			draw();
		},
		s: () => run("send"),
		x: (target) => withPlant(target, (id) => run("done", id)),
		w: (target) => withPlant(target, (id) => run("edit", id)),
		h: (target) => (plantAt(target) === undefined && g.look.view === "outline" ? does.log() : withPlant(target, (id) => does.hist(id))),
		l: (target) => {
			const plant = plantAt(target);
			const ask = plant === undefined ? undefined : g.openAsks(plant.id)[0];
			return ask === undefined ? toast(t("chooseAsk")) : run("later", ask.id);
		},
		"+": () => zoom(1),
		"=": () => zoom(1),
		"-": () => zoom(-1),
		_: () => zoom(-1),
		",": () => inDays((what) => shift(what, -1)),
		".": () => inDays((what) => shift(what, 1)),
		"0": () => inDays((what) => does.today(what)),
		...Object.fromEntries(JUDGED.map(([name, key]) => [key, () => (g.look.item === null ? toast(t("choosePlant")) : g.writes && cycle(g.look.item, name))])),
	};
	/** Escape: what lies on top goes first. */
	function escape(target: HTMLElement): void {
		const { look } = g;
		if (isBox(target)) {
			if (target.dataset.write !== undefined) return does["note-cancel"]();
			if (target.dataset.edit !== undefined) return does["edit-stop"]();
			if (g.over === null && g.stepEdit === null) return target.blur();
		}
		if (look.basket) look.basket = false;
		else if (look.old !== null) look.old = null;
		else if (look.log !== null && look.view === "outline") look.log = null;
		else return does.back();
		draw();
	}
	function inSearch(event: KeyboardEvent): void {
		const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
		if (step !== 0) {
			event.preventDefault();
			g.hit += step;
			drawResults();
			$(".g-res [aria-current=true]")?.scrollIntoView({ block: "nearest" });
		} else if (event.key === "Enter") {
			event.preventDefault();
			const one = g.found()[g.hit];
			g.query = "";
			if (one === undefined) return;
			if ("report" in one) does.entry(one.report.id);
			else if ("field" in one) does.area(one.field.id);
			else pick(one.plant.id);
		}
	}
	/** Enter in a box: ⌘⏎ sends or saves everywhere, a bare one only where a line is a whole. */
	function inBox(event: KeyboardEvent, box: Box): void {
		if (event.key !== "Enter") return;
		const { write, edit, ans, whole, step } = box.dataset;
		if (event.metaKey || event.ctrlKey) {
			if (write !== undefined) does["note-save"]();
			else if (edit !== undefined) does["edit-save"](g.editing);
			else if (ans !== undefined) void does["ans-send"](ans);
			else if (whole !== undefined) void does.dump();
			else return;
		} else if (event.shiftKey) return;
		else if (whole !== undefined) void does.dump();
		else if (step !== undefined) box.blur();
		else return;
		event.preventDefault();
	}
	const onKey = (event: KeyboardEvent): void => {
		// Not ours: a key for another part of the page, or for an input method.
		const target = event.target as HTMLElement;
		if (event.isComposing || composing || event.keyCode === IME_KEY || event.defaultPrevented) return;
		if (!root.contains(target) && target !== document.body && !target.contains(root)) return;
		if (root.offsetParent === null) return;
		const { key } = event;
		if (key === "Enter" && isBox(target) && g.over === null) return inBox(event, target);
		if (event.metaKey || event.ctrlKey || event.altKey) return;
		g.keyed = true;
		if (key === "Escape") {
			event.preventDefault();
			return escape(target);
		}
		if (g.over === "find") return inSearch(event);
		if (isBox(target) || (g.over !== null && key !== "?") || g.world.empty) return;
		if (g.carry !== null && key === "Enter") {
			event.preventDefault();
			const day = target.dataset.day;
			if (g.look.view === "calendar") place(g.carry, g.look.cal.day);
			else if (day !== undefined) place(g.carry, day, undefined, target.dataset.lane);
			return;
		}
		if (key.startsWith("Arrow")) {
			event.preventDefault();
			return arrows(key);
		}
		const digit = /^Digit([1-9])$/.exec(event.code)?.[1];
		if (digit !== undefined) {
			const field = g.world.fields[+digit - 1 + (event.shiftKey ? 9 : 0)];
			if (field === undefined) return;
			event.preventDefault();
			// The same number again keeps it open.
			if (g.look.view !== "map" || g.look.area !== field.id || g.look.item !== null) does.area(field.id);
			return;
		}
		const button = target.closest("button,summary,a");
		if (key === "Enter") return enter(event, target, button);
		if (key === " ") {
			if (button !== null || g.look.view !== "mile") return;
			event.preventDefault();
			return arrows("");
		}
		const hit = KEYS[key.length === 1 ? key.toLowerCase() : key];
		if (hit === undefined) return;
		event.preventDefault();
		hit(target);
	};
	/** Enter goes one step further in; on a button it presses the button. */
	function enter(event: KeyboardEvent, target: HTMLElement, button: Element | null): void {
		const { look } = g;
		if (look.view === "map" && target.classList.contains("hex") && look.area !== null) {
			event.preventDefault();
			$(".g-card .row")?.focus();
			return;
		}
		if (button !== null && !(look.item !== null && target.dataset.f === `item:${look.item}`)) return;
		if (look.view === "calendar" && look.item === null) return does.day(look.cal.day);
		if (look.item === null) return;
		event.preventDefault();
		does.deep();
	}
	addEventListener("keydown", onKey, { signal: ends.signal });

	// ---------- the frame's size, and the state ----------
	const size = () => {
		const width = root.clientWidth;
		if (width === 0) return false;
		const was = root.dataset.size;
		root.dataset.size = width <= NARROW ? "narrow" : width <= MIDDLE ? "mid" : "wide";
		root.toggleAttribute("data-tiny", width <= TINY);
		g.narrow = width <= NARROW;
		return was !== root.dataset.size;
	};
	const watch = new ResizeObserver(() => {
		if (size()) news();
	});
	size();
	watch.observe(root);
	// What stands above the box to say anything keeps clear of it, however high it grows.
	const high = new ResizeObserver(() => root.style.setProperty("--bk", `${dock.offsetHeight}px`));
	high.observe(dock);
	// A new day begins while the page is open.
	let shownDay = today();
	const midnight = setInterval(() => {
		if (shownDay === today()) return;
		shownDay = today();
		g.touched();
		news();
	}, 60_000);

	let facts: Readonly<Flat> | undefined;
	let wanted: { item?: string; entry?: string } | undefined;
	const goTo = () => {
		if (wanted === undefined || g.world.empty) return;
		const { item, entry } = wanted;
		wanted = undefined;
		if (entry !== undefined && g.world.entryOf.has(entry)) does.ask(entry);
		else if (item !== undefined) does.jump(item);
	};
	return {
		show(nowFacts, hand, writes) {
			const fresh = facts !== nowFacts || g.writes !== writes;
			if (facts !== nowFacts) g.world = worldOf(nowFacts);
			facts = nowFacts;
			g.writes = writes;
			root.toggleAttribute("data-read", !writes);
			g.touched();
			const heard = keeping.heard(hand);
			if (fresh || heard) news();
			goTo();
		},
		tell(text) {
			g.whole = text;
			void does.dump();
		},
		open(what) {
			wanted = what;
			goTo();
		},
		close() {
			keeping.flush();
			ends.abort();
			watch.disconnect();
			high.disconnect();
			clearInterval(midnight);
			clearTimeout(toasts);
			root.remove();
		},
	};
}
/** What a reader without the right to write may not do. */
const WRITES = new Set(["note", "note-save", "note-edit", "note-drop", "withdraw", "sel-note", "done", "edit", "edit-save", "edit-back", "undo-change", "ans-pick", "ans-send", "send-again", "later", "dump", "send", "open-ref", "undo-change-of", "clear-sample", "judge", "worth", "belong", "carry", "stone", "did", "step-edit", "step-take", "free", "unfree", "give", "quiet", "mask", "who-keeps", "reset", "undo", "seen"]);
