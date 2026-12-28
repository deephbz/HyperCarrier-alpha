// What stands around the views: the header, the tabs of a narrow page, what waits to be sent, search, the keys, tips.
import { dayName, short, today } from "./days.ts";
import { type Ground, ORDER, VIEWS } from "./ground.ts";
import { esc, press } from "./html.ts";
import { miniMap } from "./map.ts";
import { fieldTitle, key, mark } from "./pieces.ts";

/** The parts of the page that are drawn anew, each on its own. */
export const SKELETON = `<div class="g-app"><div class="g-head" role="banner"></div><div class="g-main" tabindex="-1"></div><aside class="g-card"></aside></div><div class="g-basket" hidden></div><button class="g-sel" data-a="sel-note" hidden></button><div class="g-tabs" role="navigation"></div><div class="g-ov ov" hidden></div><div class="g-tip" role="tooltip" hidden></div><div class="g-toast" role="status" hidden></div><div class="g-ghost" hidden></div>`;

export function header(g: Ground): string {
	const { t, look } = g;
	const waits = g.nowWaits().length;
	const here = (view: string) => (look.view === view ? "page" : "");
	const tabs = VIEWS.map((view) => `<button ${press("view", view)} aria-current="${here(view)}">${t(view)}</button>`);
	return `<h1>${esc(g.world.title || t("heading"))}</h1><nav aria-label="${t("views")}">${tabs.join("")}</nav><span class="sp"></span><button class="tool" ${press("view", "record")} aria-current="${here("record")}">${t("record")}</button><button class="tool" ${press("find")}>${t("search")} ${key("/")}</button><button class="tool next" ${press("next")}>${t("next")} ${waits > 0 ? `<b class="num">${waits}</b>` : ""} ${key("n")}</button><button class="tool" ${press("keys")} aria-label="${t("keys")}">?</button>${miniMap(g)}`;
}
export function tabs(g: Ground): string {
	const { t, look } = g;
	const waits = g.nowWaits().length;
	return `${VIEWS.map((view) => `<button ${press("view", view, `tab:${view}`)} aria-current="${look.view === view ? "page" : ""}">${t(view === "mile" ? "mileShort" : view)}</button>`).join("")}<button class="nx" ${press("next", undefined, "tabn")}>${t("next")} ${waits || ""}</button>`;
}

// ---------- the basket: drafts, and the box to say anything ----------
const placeName = (g: Ground, plant: string | null, title: string) =>
	plant === null ? g.t("whole") : plant.startsWith("f:") ? g.fieldName(plant.slice(2)) : `${g.world.numbers.get(plant) ?? ""} ${g.plant(plant)?.title ?? title}`;
function changeName(g: Ground, kind: "edit" | "done", id: string): string {
	const [plant, name] = id.split("|") as [string, string];
	const title = g.plant(plant)?.title ?? plant;
	return kind === "edit" ? g.t("editIn", fieldTitle(g, name), title, g.hand.edit[id]!.text) : g.t(g.hand.done[id]!.back ? "notDoneAfterAll" : "doneIn", title);
}
/** The last thing they poured in: on its way, or sorted, with the reply. */
function dumpState(g: Ground): string {
	const { t, hand, look, world } = g;
	const id = g.mineDump ?? Object.entries(hand.sent).sort((a, b) => b[1].at.localeCompare(a[1].at))[0]?.[0];
	if (id === undefined || look.hush === id) return "";
	const dump = world.dumps.find((one) => one.id === id);
	if (dump !== undefined) return `<button class="lnk2" ${press("dump-of", id)}>${t("sorted", g.s(dump.reply))}</button>`;
	const poured = hand.sent[id];
	return poured === undefined ? "" : `<button class="lnk2" ${press("view", "record", "bsent")}>${t(poured.sent === undefined ? "notReachedSay" : "notSortedSay", g.s(poured.text).slice(0, 60))}</button>`;
}
export const BASKET = (g: Ground) =>
	`<div class="g-bkt"></div><div class="br dump"><textarea rows="1" data-whole data-f="whole" aria-label="${g.t("tellChief")}" placeholder="${g.t("tellAnything")}"></textarea><button class="btn pri" ${press("dump")} hidden></button></div>`;
export function basket(g: Ground): string {
	const { t, look } = g;
	const { notes, changes } = g.drafts();
	const any = notes.length + changes.length > 0;
	const begun = Boolean(g.writing?.text.trim());
	let html = "";
	if (look.basket && any) {
		const noted = notes.map((note) => `<div class="dr"><div><span class="mut sm">${g.s(placeName(g, note.plant, note.title))}</span>${note.quote ? `<span class="quote">${g.s(note.quote)}</span>` : ""}<span>${esc(note.text)}</span></div><button class="lnk sm" ${press("note-drop", note.id, `bd${note.id}`)}>${t("remove")}</button></div>`);
		const changed = changes.map(([kind, id]) => `<div class="dr"><div>${g.s(changeName(g, kind, id))}</div><button class="lnk sm" ${press("undo-change", `${kind}::${id}`)}>${t("takeBack")}</button></div>`);
		html += `<div class="bb">${noted.join("")}${changed.join("")}</div>`;
	}
	if (any || begun || g.sentSay || g.failed === "all") {
		const what = g.failed === "all" ? `<span class="err">${t(g.world.sample ? "noSendSample" : "noSend")}</span>` : any ? t("draftsSay", notes.length, changes.length) : esc(g.sentSay) || t("noteBegun");
		const send = any || begun ? `<button class="btn pri" ${press("send")} ${g.sending === null ? "" : "disabled"}>${t(g.sending === "all" ? "sending" : "sendTogether")} ${key("s")}</button>` : "";
		html += `<div class="br"><button class="lnk2" ${press("basket")} aria-expanded="${look.basket}">${what}</button>${send}</div>`;
	}
	const state = g.failed === "dump" ? `<span class="err">${t(g.world.sample ? "noSendSample" : "noSend")}</span>` : dumpState(g);
	return html + (state && `<div class="br became">${state}</div>`);
}

// ---------- search and keys ----------
const HITS = 40;
export const searchBox = (g: Ground) => `<div class="box" role="dialog" aria-label="${g.t("search")}"><input data-q type="search" aria-label="${g.t("search")}" placeholder="${g.t("searchPlaceholder")}" autocomplete="off"><div class="g-res"></div></div>`;
export function results(g: Ground): string {
	const { t } = g;
	const found = g.found();
	g.hit = Math.max(0, Math.min(g.hit, found.length - 1));
	if (g.query === "") return "";
	if (found.length === 0) return `<p class="mut none">${t("noWords")}</p>`;
	return found.slice(0, HITS).map((one, n) => {
		const on = `aria-current="${n === g.hit}"`;
		if ("report" in one) return `<button class="row" ${press("entry", one.report.id, `r${n}`)} ${on}><i></i><span class="t">${g.s(one.report.title)}</span><span class="r">${t(one.report.kind as "found")}</span></button>`;
		if ("field" in one) return `<button class="row" ${press("area", one.field.id, `r${n}`)} ${on}><i></i><b>${esc(one.field.name)}</b><span class="r">${t("field")}</span></button>`;
		return `<button class="row" ${press("item", one.plant.id, `r${n}`)} ${on}>${mark(g, g.shown(one.plant))}<span class="t">${g.s(one.plant.title)}</span><span class="r">${esc(g.fieldName(one.plant.area))}</span></button>`;
	}).join("");
}
const KEYS = [["m o c t", "keyViews"], ["n", "keyNext"], ["1–9, ⇧1–⇧9", "keyFields"], ["/", "search"], ["← ↑ ↓ →", "keyArrows"], ["⏎", "keyEnter"], ["Esc", "keyEsc"], ["+ −", "keyZoom"], [", .", "keyEarlier"], ["0", "todayButton"], ["p", "keyDay"], ["space", "keySpace"], ["v u i e", "keyJudge"], ["a", "keyNote"], ["s", "sendTogether"], ["d", "tellChief"], ["r", "keyRecord"], ["x", "done"], ["w", "keyEdit"], ["h", "whatChanged"], ["l", "remindLater"], ["z", "undo"], ["?", "keys"]] as const;
export function keysBox(g: Ground): string {
	const { t } = g;
	const rows = KEYS.map(([keys, text]) => `<span>${keys.split(keys === ", ." ? " " : /, | /).map((one) => `<kbd>${one}</kbd>`).join(" ")}</span><span>${t(text)}</span>`);
	const hidden = g.hand.settings.mask !== false;
	return `<div class="box" role="dialog" aria-label="${t("keys")}" tabindex="-1"><div class="keysg">${rows.join("")}</div><h3>${t("keepsTitle")}</h3><p class="mut">${t("keepsSay", g.world.made ? g.at(g.world.made) : t("never"))}</p><div class="acts"><button class="btn" ${press("mask")} aria-pressed="${hidden}">${t(hidden ? "maskOn" : "maskOff")}</button><button class="btn" ${press("who-keeps")}>${t("whoKeeps")}</button><button class="btn" ${press("reset")}>${t("clearUnsent")}</button><button class="btn pri" ${press("back")}>${t("close")} ${key("Esc")}</button></div></div>`;
}

// ---------- tips: one level more, on hover or focus ----------
export function tipText(g: Ground, what: string): string {
	const { t, world } = g;
	const cut = what.indexOf(":");
	const [kind, of] = cut < 0 ? [what, ""] : [what.slice(0, cut), what.slice(cut + 1)];
	const touched = (day: string | undefined) => (day ? t("lastTouchedTitle", g.day(day)) : t("lastUnknown"));
	const plant = g.plant(of);
	if (kind === "area") {
		const field = world.fieldOf.get(of);
		if (field === undefined) return "";
		const states = g.plantsIn(of).filter((one) => one.kind === "project").map((one) => g.shown(one));
		const counts = ORDER.filter((shown) => states.includes(shown)).map((shown) => `${states.filter((one) => one === shown).length} ${t(shown).toLowerCase()}`);
		return `<b>${esc(field.name)}</b>${g.s(field.line)}<br><span class="mut">${counts.length > 0 ? `${counts.join(", ")}. ` : ""}${touched(g.lastIn(of))}.</span>`;
	}
	if (kind === "seat" && plant !== undefined) {
		const day = g.dayOf(plant);
		return `<b>${g.s(plant.title)}</b><span class="mut">${t(g.shown(plant))}${day === null ? "" : `, ${g.day(day)}`}. ${touched(plant.last)}.</span>`;
	}
	if (kind === "words") return `<b>${t("yourWords")}</b>${esc(g.roads()[+of]?.words)}`;
	if (kind === "step" && plant !== undefined) return `<b>${g.s(plant.title)}</b>${g.s(plant.next)}`;
	if (kind === "strand") return touched(of);
	if (kind === "free") return t("tipFree");
	if (kind === "st") return t("tipStone");
	if (kind === "tr") {
		const [road, day] = of.split("|") as [string, string];
		const n = g.traces([day]).road[road];
		return `<b>${dayName(day)} ${short(day)}</b>${g.hand.did[`${road}:${day}`] ? t("saidDid") : day > today() ? t("tipPlan") : n ? t("tipTraces", n) : t("tipNoTrace")}`;
	}
	if (kind === "bar") {
		const rest = Object.entries(g.traces([of]).rest).sort((a, b) => b[1] - a[1]);
		return `<b>${dayName(of)} ${short(of)}</b>${rest.length === 0 ? t("noTrace") : rest.map(([id, n]) => `${esc(g.sourceName(id))} ${n}`).join("<br>")}`;
	}
	if (kind === "seg") {
		const at = of.lastIndexOf("|");
		return `<b>${esc(of.slice(0, at))}</b>${t("messagesN", +of.slice(at + 1))}`;
	}
	return "";
}
