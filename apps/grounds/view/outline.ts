// The outline: Fields, plants and small matters in their lasting order, one line each. Details open in place; the tools
// of a row stand at its end.
import type { Ground, Shown } from "./ground.ts";
import { esc, press } from "./html.ts";
import { short } from "./days.ts";
import { askMark, comesUp, fieldTitle, history, mark, notes, plantCard } from "./pieces.ts";
import type { Plant } from "./world.ts";

const ICONS = {
	note: '<path d="M3 4h12v8H8l-3.5 3V12H3z"/>',
	edit: '<path d="M4 14l.8-3L12 3.8 14.2 6 7 13.2z"/>',
	hist: '<circle cx="9" cy="9" r="6"/><path d="M9 5.5V9l2.4 1.6"/>',
} as const;
const icon = (name: keyof typeof ICONS) => `<svg viewBox="0 0 18 18" aria-hidden="true">${ICONS[name]}</svg>`;
const ASKS = 5;
const CHANGES = 12;
const ALL_CHANGES = 400;

/** 0: Fields alone, 1: their plants, 2: everything; -1: some of it. */
export function level({ world, look }: Ground): number {
	const open = (kind: string) => (one: { id: string }) => look.open[`${kind}:${one.id}`] === true;
	if (world.fields.every(open("a"))) return world.plants.every(open("i")) ? 2 : 1;
	return world.fields.some(open("a")) ? -1 : 0;
}

export function outlineView(g: Ground): string {
	const { t, world, look } = g;
	g.rows = [];
	const fresh = world.plants.filter((plant) => g.isFresh(plant));
	const changed = world.changes[0];
	const now = level(g);
	const levels = (["levelFields", "levelPlants", "levelAll"] as const).map((name, n) => `<button ${press("level", n)} class="${now === n ? "set" : ""}" aria-pressed="${now === n}">${t(name)}</button>`);
	const news = fresh.length === 0 ? "" : `<span class="new"><button class="lnk" ${press("log", "fresh")}>${t("newSince", fresh.length)}</button> <button class="lnk" ${press("seen")}>${t("markRead")}</button></span>`;
	let html = `<div class="ol"><div class="olhead"><button class="lnk" ${press("log")} aria-expanded="${look.log !== null}">${icon("hist")} ${t("changed", changed ? g.at(changed.at) : t("never"))}</button>${news}<span class="sp"></span><span class="seg" role="group" aria-label="${t("foldLabel")}">${levels.join("")}</span></div>`;
	if (look.log !== null) html += changesBox(g);
	html += asksBox(g);
	for (const field of world.fields) {
		const id = `a:${field.id}`;
		const all = g.plantsIn(field.id);
		const small = all.filter((plant) => plant.kind !== "project");
		const waits = g.waitsIn(field.id);
		const newer = all.filter((plant) => g.isFresh(plant)).length;
		const right = [newer > 0 ? t("newCount", newer) : "", waits > 0 ? `<b class="ak">${t("asks", waits)}</b>` : ""].filter(Boolean).join(" · ");
		html += `<section class="fd">${line(g, id, { title: esc(field.name), cls: "a", say: `<span class="ln">${g.s(field.line)}</span>`, right })}<div class="un">${notes(g, `f:${field.id}`)}</div>`;
		if (look.open[id]) {
			html += `<div class="kids">${all.filter((plant) => plant.kind === "project").map((plant) => plantRow(g, plant)).join("")}`;
			if (small.length > 0) html += line(g, `s:${field.id}`, { title: t("small"), say: String(small.length) }) + (look.open[`s:${field.id}`] ? `<div class="kids">${small.map((plant) => plantRow(g, plant)).join("")}</div>` : "");
			html += "</div>";
		}
		html += "</section>";
	}
	const lost = world.plants.filter((plant) => !world.fieldOf.has(plant.area));
	if (lost.length > 0) html += `<section class="fd"><p class="mut">${t("noField")}</p><div class="kids">${lost.map((plant) => plantRow(g, plant)).join("")}</div></section>`;
	return `${html}</div>`;
}

function changesBox(g: Ground): string {
	const { t, world, look } = g;
	const only = look.log === "fresh";
	const list = only ? world.changes.filter((one) => one.at > g.seenAt()) : world.changes.slice(0, look.open.alll ? ALL_CHANGES : CHANGES);
	const rows = list.map(({ at, plant, why, was }) => `<li class="${at > g.seenAt() ? "fresh" : ""}"><time class="num">${g.at(at)}</time><div><button ${press("jump", plant.id, `log${at}${plant.id}`)}><span class="n num">${world.numbers.get(plant.id)}</span> ${g.s(plant.title)}</button><p class="mut">${was === null ? t("planted") : Object.keys(was).map((name) => fieldTitle(g, name)).join(", ")}${why ? `. ${g.s(why)}` : ""}</p></div></li>`);
	return `<section class="log" aria-label="${t("whatChanged")}"><div class="top"><b>${only ? t("newSinceTitle") : t("whatChanged")}</b><button class="close on" ${press("log")} aria-label="${t("close")}">×</button></div><ol class="hist">${rows.join("")}</ol>${only || look.open.alll || world.changes.length <= CHANGES ? "" : `<button class="lnk sm" ${press("toggle", "alll")}>${t("earlier")}</button>`}</section>`;
}

function asksBox(g: Ground): string {
	const { t, look } = g;
	const waits = g.waits();
	if (waits.length === 0) return "";
	const rows = (look.open.allw ? waits : waits.slice(0, ASKS)).map((ask) => `<button ${press("ask", ask.id, `wait:${ask.id}`)}>${askMark(g, ask)}<span><span class="n num">${g.world.numbers.get(g.plantOfAsk(ask) ?? "") ?? ""}</span> ${g.s(ask.title)}${comesUp(g, ask)}</span><span class="r">${ask.by === undefined ? "" : g.due(ask.by)}</span></button>`);
	return `<nav class="wait" aria-label="${t("asksTitle")}"><span class="mut sm">${t("asksTitle")}</span>${rows.join("")}${waits.length > ASKS ? `<button class="lnk sm" ${press("toggle", "allw")}>${look.open.allw ? t("fewer") : t("moreCount", waits.length - ASKS)}</button>` : ""}</nav>`;
}

type Line = { plant?: Plant; title: string; cls?: string; say?: string; right?: string };
function line(g: Ground, id: string, { plant, title, cls = "", say, right = "" }: Line): string {
	const { t, look } = g;
	g.rows.push(id);
	const of = id.slice(2);
	const here = id === `i:${look.item}` || (look.item === null && id === `a:${look.area}`);
	const tool = (does: keyof typeof ICONS, label: string, on: boolean) => `<button class="ti" ${press(does, id.startsWith("a:") ? `f:${of}` : of, `${does}:${id}`)} aria-pressed="${on}" aria-label="${label}" title="${label}">${icon(does)}</button>`;
	let tick = '<span class="tick"><i class="tw"></i></span>';
	if (plant !== undefined) {
		const shown = g.shown(plant);
		const done = g.isDone(plant.id);
		// An ask is closed by its answer, never by a tick.
		tick = shown === "you" || shown === "yet" ? `<span class="tick">${mark(g, shown)}</span>` : `<button class="tick" ${press("done", of, `tick:${of}`)} role="checkbox" aria-checked="${done}" aria-label="${t("doneOf", title)}" title="${t(done ? "untick" : "markDone")}">${mark(g, shown)}</button>`;
	}
	const tools = plant !== undefined
		? tool("note", t("noteOn", title), g.writing?.plant === of) + tool("edit", t("editOf", title), g.editing === of) + tool("hist", t("changedIn", title), look.open[`h:${of}`] === true)
		: id.startsWith("a:") ? tool("note", t("noteOn", title), g.writing?.plant === `f:${of}`) : "";
	return `<div class="o ${cls}" data-row="${esc(id)}" ${plant === undefined ? "" : `data-card="${esc(of)}"`} aria-current="${here}">${tick}<button class="name" ${press("ol", id, `ol:${id}`)} aria-expanded="${look.open[id] === true}"><span class="n num">${g.world.numbers.get(plant === undefined ? id : of) ?? ""}</span><span class="t">${title}</span>${say ? `<span class="sy">${say}</span>` : ""}</button><span class="r">${right}</span><span class="tl">${tools}</span></div>`;
}

const SAID: Partial<Record<Shown, "saysOthers" | "saysIdea" | "saysResting">> = { oth: "saysOthers", idea: "saysIdea", stop: "saysResting" };
function plantRow(g: Ground, plant: Plant): string {
	const { t, look } = g;
	const id = `i:${plant.id}`;
	const day = g.dayOf(plant);
	const shown = g.shown(plant);
	const quiet = g.isQuiet(plant);
	const word = SAID[shown];
	const cls = [quiet || shown === "done" || shown === "stop" ? "old" : "", g.isFresh(plant) ? "fresh" : "", shown === "done" ? "dn" : ""].filter(Boolean).join(" ");
	const say = word !== undefined ? t(word) : shown === "done" ? t(g.hand.done[plant.id]?.sent ? "saysDone" : "saysDoneNotSent") : "";
	const under = look.open[id] || g.editing === plant.id ? plantCard(g, plant, true) : look.open[`h:${plant.id}`] ? history(g, plant) : "";
	return `<section class="pl">${line(g, id, { plant, title: g.s(g.say(plant, "title")), cls, say, right: day !== null ? g.due(day) : quiet ? t("last", short(plant.last!)) : "" })}<div class="un">${notes(g, plant.id)}${under}</div></section>`;
}
