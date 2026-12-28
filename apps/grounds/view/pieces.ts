// The small parts every view is made of: a state's mark, a row, a key, an ask, a report, a note, one plant whole.
import { DO, type Log } from "../contract.ts";
import { gap, local, short, today } from "./days.ts";
import { EDITED, type Edited, type Ground, JUDGED, type Shown } from "./ground.ts";
import { esc, linked, markdown, press } from "./html.ts";
import { isAsk, type Plant, type Report } from "./world.ts";
import { type Note } from "../contract.ts";

const PAST = ["title", "purpose", "next", "state", "due", "doubt", "area"] as const;
type PastName = (typeof PAST)[number];
/** What a part of a plant is called; "next" is the header's word for the next ask. */
export const fieldTitle = (g: Ground, name: string) => (name === "next" ? g.t("nowNext") : PAST.includes(name as PastName) ? g.t(name as PastName) : name);
const GLANCE = 130;
export const mark = (g: Ground, shown: Shown) => `<i class="d ${shown}" role="img" aria-label="${g.t(shown)}"></i>`;
export const key = (name: string) => `<kbd class="wide">${name}</kbd>`;
export const last = (g: Ground, plant: Plant) => g.t("last", short(plant.last!));

const notesOf = (g: Ground, id: string | null) => Object.values(g.hand.note).filter((note) => (note.plant ?? null) === id).sort((a, b) => a.at.localeCompare(b.at));
const noteCount = (g: Ground, id: string) => {
	const n = notesOf(g, id).filter((note) => g.hand.taken[note.id] === undefined).length;
	return n === 0 ? "" : `<span class="nn">${g.t("notes", n)}</span>`;
};

export function row(g: Ground, plant: Plant): string {
	const day = g.dayOf(plant);
	const quiet = g.isQuiet(plant);
	return `<button class="row${quiet ? " old" : ""}${g.isFresh(plant) ? " fresh" : ""}" ${press("item", plant.id)} data-drag="${esc(plant.id)}" aria-current="${g.look.item === plant.id}">${mark(g, g.shown(plant))}<span class="t">${g.s(g.say(plant, "title"))}${noteCount(g, plant.id)}</span><span class="r">${day !== null ? g.due(day) : quiet ? last(g, plant) : ""}</span></button>`;
}
/** When an ask that does not press yet will. */
export const comesUp = (g: Ground, ask: Report) => (g.when(ask) === "later" ? `<span class="up">${g.t("comesUp", short(g.start(ask)!))}</span>` : "");
export const askMark = (g: Ground, ask: Report) => mark(g, g.when(ask) === "now" ? "you" : "yet");
export function askRow(g: Ground, ask: Report): string {
	const plant = g.plantOfAsk(ask);
	return `<button class="row" ${press("ask", ask.id)}${plant === undefined ? "" : ` data-drag="${esc(plant)}"`} aria-current="${plant !== undefined && g.look.item === plant}">${askMark(g, ask)}<span class="t">${g.s(ask.title)}${comesUp(g, ask)}</span><span class="r">${ask.by === undefined ? "" : g.due(ask.by)}</span></button>`;
}
/** Folds away; `id` keeps it open while the page is drawn anew. */
export const fold = (g: Ground, id: string, title: string, body: readonly string[]) =>
	body.length === 0 ? "" : `<details ${g.look.open[id] ? "open" : ""} data-o="${esc(id)}"><summary data-f="${esc(id)}">${title}</summary>${body.join("")}</details>`;
/** `Name. text`, with amounts in full: only for what was opened. */
const line = (g: Ground, name: string, text: string | undefined) => (text ? [`<p class="kv"><span class="mut">${name}.</span> ${linked(g.inFull(text))}</p>`] : []);

// ---------- notes ----------
function noteLine(g: Ground, note: Note): string {
	const { t } = g;
	const taken = g.hand.taken[note.id];
	const open = `n:${note.id}`;
	if (taken !== undefined && !g.look.open[open]) return `<button class="taken" ${press("toggle", open)}>${t("yourNoteTaken", g.at(local(taken.at)))}</button>`;
	const said = taken !== undefined ? t("takenUp", g.at(local(taken.at))) : note.sent !== undefined ? t("withThem", g.at(local(note.sent))) : t("notSent");
	const ways =
		taken !== undefined
			? `<button class="lnk" ${press("toggle", open)}>${t("fold")}</button>`
			: note.sent !== undefined
				? `<button class="lnk" ${press("withdraw", note.id)}>${t("withdraw")}</button>`
				: `<button class="lnk" ${press("note-edit", note.id)}>${t("edit")}</button><button class="lnk" ${press("note-drop", note.id)}>${t("remove")}</button>`;
	return `<div class="note" data-n="${esc(note.id)}">${note.quote ? `<span class="quote">${g.s(note.quote)}</span>` : ""}<span>${esc(note.text)}</span><span class="ns">${said}${ways}</span>${taken?.what ? `<span class="mut">${esc(taken.what)}</span>` : ""}</div>`;
}
function composer(g: Ground, id: string | null): string {
	const { t, writing } = g;
	if (writing === null || (writing.plant ?? null) !== id) return "";
	return `<div class="form">${writing.quote ? `<span class="quote">${esc(writing.quote)}</span>` : ""}<textarea rows="2" data-write data-f="write" aria-label="${t("note")}" placeholder="${t("notePlaceholder")}">${esc(writing.text)}</textarea><div class="acts"><button class="btn pri" ${press("note-save")}>${writing.id === undefined ? t("addNote") : t("save")} ${key("⌘⏎")}</button><button class="btn" ${press("note-cancel")}>${t("cancel")}</button></div></div>`;
}
export const notes = (g: Ground, id: string | null) => composer(g, id) + notesOf(g, id).filter((note) => note.id !== g.writing?.id).map((note) => noteLine(g, note)).join("");

// ---------- asks ----------
const optionSaid = (g: Ground, ask: Report, option: string | undefined) => {
	const { t } = g;
	if (option === undefined) return "";
	if (option === DO.later) return t("remindOn", short(g.start(ask) ?? today()));
	return option === DO.done ? t("iDid") : option === DO.part ? t("iDidPart") : option === DO.no ? t("iWillNot") : option;
};
/** What they answered or said on a report, and what became of it. */
function saidOn(g: Ground, entry: Report, full: boolean): string {
	const said = g.hand.said[entry.id];
	if (said === undefined) return "";
	const { t } = g;
	const taken = g.hand.taken[entry.id];
	const words = [optionSaid(g, entry, said.option), said.words].filter(Boolean).join(". ");
	const state = taken !== undefined ? t("takenUp", g.at(local(taken.at))) : said.sent === undefined ? t("notReached") : t("sentAt", g.at(local(said.at)));
	return `<div class="note"><span>${full ? esc(words) : g.s(words)}</span><span class="ns">${state}${said.sent === undefined && taken === undefined ? `<button class="lnk" ${press("send-again", entry.id)}>${t("sendAgain")}</button>` : ""}</span>${taken?.what ? `<span class="mut">${esc(taken.what)}</span>` : ""}</div>`;
}
function answerBox(g: Ground, entry: Report, hint: string, more = ""): string {
	const { t } = g;
	const mine = g.hand.ans[entry.id];
	return `<textarea rows="1" data-ans="${esc(entry.id)}" data-f="ans:${esc(entry.id)}" aria-label="${t("ownWords")}" placeholder="${hint}">${esc(mine?.text)}</textarea><div class="acts"><button class="btn pri" ${press("ans-send", entry.id)} ${mine?.option || mine?.text ? "" : "hidden"}>${g.sending === entry.id ? t("sending") : isAsk(entry) ? t("sendAnswer") : t("send")}</button>${more}</div>${g.failed === entry.id ? `<p class="err">${t("noSend")}</p>` : ""}`;
}
const checked = (g: Ground, entry: Report) => line(g, g.t("checked"), entry.checked || g.t("unchecked"));
const brief = (g: Ground, entry: Report) => (entry.brief === undefined ? "" : fold(g, `d:b:${entry.id}`, g.t("wholeStory"), [`<div class="md">${g.look.open[`d:b:${entry.id}`] ? markdown(g.inFull(entry.brief)) : ""}</div>`]));

export function ask(g: Ground, a: Report, deep: boolean): string {
	const { t } = g;
	const open = g.isOpen(a);
	const mine = g.hand.ans[a.id];
	const again = `again:${a.id}`;
	const facts = [
		a.by !== undefined && t(gap(today(), a.by) < 0 ? "was" : "by", short(a.by)),
		a.time,
		g.snoozed(a) ? t("backOn", short(g.start(a)!)) : open && g.when(a) === "later" && t("comesUp", short(g.start(a)!)),
	];
	const head = `<b>${open ? askMark(g, a) : mark(g, "done")}<span>${g.s(a.title)}</span>${g.isNew(a) ? ` <small class="nw">${t("new")}</small>` : ""}</b><p class="meta">${facts.filter((one) => typeof one === "string").map(esc).join(" · ")}</p>${saidOn(g, a, deep)}`;
	if (!deep || (!open && !g.look.open[again])) return `<section class="ask">${head}${deep ? `<button class="lnk sm" ${press("toggle", again)}>${t("changeAnswer")}</button>` : ""}</section>`;
	const options: readonly { name: string; label?: string; gain?: string; cost?: string }[] =
		a.kind === "do" ? [{ name: DO.done, label: t("iDid") }, { name: DO.part, label: t("iDidPart") }, { name: DO.no, label: t("iWillNot") }] : (a.options ?? []);
	const best = options.map((one) => one.name).filter((name) => a.suggest?.includes(name)).sort((x, y) => y.length - x.length)[0];
	const choices = options.map((one) => `<button class="opt" ${press("ans-pick", `${a.id}|${one.name}`)} aria-pressed="${mine?.option === one.name}"><b>${esc(g.inFull(one.label ?? one.name))}</b>${one.name === best ? ` <small class="mut">${t("suggested")}</small>` : ""}${one.gain ? `<span>${esc(g.inFull(one.gain))}</span>` : ""}${one.cost ? `<span>${t("cost", esc(g.inFull(one.cost)))}</span>` : ""}</button>`);
	const later = g.snoozed(a) ? "" : `<button class="btn" ${press("later", a.id)}>${t("remindLater")} ${key("l")}</button>`;
	const rests = [...line(g, t("hard"), a.hard), ...line(g, t("soft"), a.soft), ...line(g, t("ifLate"), a.late), ...line(g, t("stalls"), a.stalls), ...(a.kind === "choose" || a.checked ? checked(g, a) : [])];
	return `<section class="ask">${head}${a.how ? `<p class="how">${linked(g.inFull(a.how))}</p>` : ""}${a.suggest && a.suggest !== best ? line(g, t("suggestedName"), a.suggest).join("") : ""}<div class="opts" role="group" aria-label="${g.s(a.title)}">${choices.join("")}</div>${answerBox(g, a, t(mine?.option ? "addWord" : "orOwnWords"), later)}${fold(g, `d:${a.id}`, t("restsOn"), rests)}${brief(g, a)}</section>`;
}

/** What an agent decided, finished or found: a line, all of it when opened, and a place for a word on it. */
export function report(g: Ground, one: Report): string {
	const { t } = g;
	const id = `e:${one.id}`;
	const open = g.look.open[id] === true;
	const where = g.plant(g.plantOfAsk(one));
	const body = () => {
		const told =
			one.kind === "decided"
				? [...line(g, t("why"), one.why), ...line(g, t("takeItBack"), one.undo)]
				: one.kind === "done"
					? [...line(g, t("before"), one.before), ...line(g, t("after"), one.after), ...line(g, t("notUntil"), one.waits), ...line(g, t("howMeasured"), one.how), ...line(g, t("risk"), one.risk), ...line(g, t("where"), one.where)]
					: [`<p class="kv">${linked(g.inFull(one.text))}</p>`, ...line(g, t("source"), one.source)];
		return `<div class="un">${told.join("")}${checked(g, one).join("")}${brief(g, one)}${saidOn(g, one, true)}${answerBox(g, one, t("disagree"))}${where === undefined ? "" : `<button class="lnk sm" ${press("jump", where.id, `rj${one.id}`)}>${g.s(where.title)}</button>`}</div>`;
	};
	const lane = g.world.lanes.find((other) => other.id === one.lane)?.name ?? one.lane;
	return `<div class="rep${g.isNew(one) ? " fresh" : ""}"><button class="rh" ${press("toggle", id)} aria-expanded="${open}"><span class="t">${g.s(one.title)}</span><span class="mut sm">${esc(lane)}${g.hand.said[one.id] ? t("youAnswered") : ""}</span></button>${open ? body() : ""}</div>`;
}

// ---------- rules, and one plant ----------
export function rule(g: Ground, one: Ground["world"]["rules"][number]): string {
	const names = one.raises?.split(" ").map((id) => g.s(g.world.fieldOf.get(id)?.name ?? g.plant(id)?.title ?? id)).join(", ");
	return `<blockquote>${g.s(one.words)}<span class="mut sm">${g.t(one.by === "said" ? "yourWords" : "agreed")}, ${short(one.date)}${names ? g.t("putsFirst", names) : ""}</span></blockquote>`;
}
export const rules = (g: Ground, scope: string) => (g.world.rulesOf.get(scope) ?? []).map((one) => rule(g, one)).join("");

function field(g: Ground, plant: Plant, name: Edited): string {
	const { t } = g;
	const words = g.say(plant, name);
	if (g.editing === plant.id)
		return `<label class="ef"><span class="mut sm">${fieldTitle(g, name)}</span><textarea rows="${Math.min(8, Math.ceil(words.length / 34) + 1)}" data-edit="${name}" data-f="edit:${name}">${esc(g.editText[name] ?? words)}</textarea></label>`;
	if (words === "") return "";
	const mine = g.edited(plant, name);
	const state = mine === null ? "" : ` <span class="ns">${t(mine.sent === undefined ? "yoursNotSent" : "yoursWithThem")}<button class="lnk" ${press("edit-back", `${plant.id}|${name}`)}>${t("takeBack")}</button>${(plant[name] ?? "") !== mine.was ? t("changedSince") : ""}</span>`;
	return `<p class="kv"${mine === null ? "" : " data-mine"}><span class="mut">${fieldTitle(g, name)}.</span> <span data-field="${name}">${linked(g.listed(words))}</span>${state}</p>`;
}
const editForm = (g: Ground, plant: Plant) =>
	`<div class="form">${EDITED.map((name) => field(g, plant, name)).join("")}<div class="acts"><button class="btn pri" ${press("edit-save", plant.id)}>${g.t("save")} ${key("⌘⏎")}</button><button class="btn" ${press("edit-stop")}>${g.t("cancel")}</button></div></div>`;

function judgement(g: Ground, plant: Plant): string {
	const { t } = g;
	const rows = JUDGED.map(([what]) => {
		const set = g.hand.judge[plant.id]?.[what];
		const proposal = g.proposed(plant, what);
		const steps = [1, 2, 3].map((n) => `<button ${press("judge", `${plant.id}|${what}|${n}`)} class="${set === n ? "set" : set === undefined && proposal?.[0] === n ? "prop" : ""}" aria-pressed="${set === n}">${t("judged", what, n)}</button>`);
		return `<span>${t(what)}</span><span class="seg" role="group" aria-label="${t(what)}">${steps.join("")}</span><span class="why">${set !== undefined ? t("yours") : proposal !== null ? t("proposed", esc(proposal[1])) : t("unknown")}</span>`;
	});
	return `<div class="judge">${rows.join("")}</div>`;
}


/** The plant before its `n` newest changes and that one. */
const asWas = (plant: Plant, n: number): Plant => Object.assign({ ...plant }, ...plant.past.slice(0, n + 1).map(([, , was]) => was)) as Plant;
function value(g: Ground, name: string, now: unknown): string {
	if (!now) return g.t("nothing");
	const text = String(now);
	return name === "state" ? g.t(text as Shown).toLowerCase() : name === "area" ? g.fieldName(text) : name === "due" ? short(text) : g.listed(text);
}
const logLine = (g: Ground, log: Log) => `<li class="${log.at > g.seenAt() ? "fresh" : ""}"><time class="num">${g.at(log.at)}</time><div><p>${g.s(log.change)}</p>${log.why ? `<p class="mut">${g.t("because", g.s(log.why))}</p>` : ""}</div></li>`;

/** Every change of one plant, and the plant as it was. */
export function history(g: Ground, plant: Plant): string {
	const { t } = g;
	const shown = g.look.old?.id === plant.id ? g.look.old.n : null;
	const rows = plant.past.map(([at, why, was], n) => {
		const after = (n === 0 ? plant : asWas(plant, n - 1)) as unknown as Record<string, unknown>;
		return `<li class="${at > g.seenAt() ? "fresh" : ""}"><time class="num">${g.at(at)}</time><div>${Object.keys(was).map((name) => `<p><span class="mut">${fieldTitle(g, name)}.</span> ${esc(value(g, name, after[name]))}</p>`).join("")}${why ? `<p class="mut">${t("because", g.s(why))}</p>` : ""}<button class="lnk" ${press("old", `${plant.id}|${n}`)} aria-pressed="${shown === n}">${t(shown === n ? "backToNow" : "asBefore")}</button></div></li>`;
	});
	const born = plant.born ? `<li><time class="num">${g.at(plant.born)}</time><p class="mut">${t("planted")}</p></li>` : "";
	const other = (g.world.logsOf.get(`item:${plant.id}`) ?? []).filter((log) => !plant.past.some(([at]) => Math.abs(Date.parse(at) - Date.parse(log.at)) < 12e4) || !log.change.includes("→"));
	return `<ol class="hist">${rows.join("")}${born}</ol>${other.length === 0 ? "" : `<h3>${t("asTold")}</h3><ol class="hist">${other.map((log) => logLine(g, log)).join("")}</ol>`}`;
}

const source = (g: Ground, plant: Plant, ref: string) => `<button class="lnk ref" ${press("ref", `${plant.id}|${ref}`)}>${g.s(ref.replace(/^https:\/\/(www\.)?/, ""))}</button>`;

/** One plant: a glance, or whole. `inline`: in the outline, under its own row. */
export function plantCard(g: Ground, plant: Plant, inline = false): string {
	const { t, look } = g;
	const area = g.world.fieldOf.get(plant.area);
	const deep = inline ? look.open[`x:${plant.id}`] === true : look.deep;
	const waiting = g.openAsks(plant.id).length > 0;
	const shown = g.shown(plant);
	const tool = (does: string, name: string, by: string, on = false) => `<button class="btn" ${press(does, plant.id)} aria-pressed="${on}">${name} ${key(by)}</button>`;
	const where = area === undefined ? `<span>${t("noField")}</span>` : `<button class="lnk" ${press("area", plant.area)}>${esc(area.name)}</button>`;
	let html = `<article class="card" data-card="${esc(plant.id)}">`;
	if (!inline) html += `<div class="top">${where}<span>·</span>${mark(g, shown)}${t(shown)}<button class="close" ${press("back")} aria-label="${t("close")}">×</button></div><h2>${g.s(g.say(plant, "title"))}</h2>`;

	if (look.old?.id === plant.id && plant.past[look.old.n] !== undefined) {
		const { n } = look.old;
		const old = asWas(plant, n);
		const facts = (["purpose", "next", "doubt"] as const).filter((name) => old[name]).map((name) => `<p class="kv"><span class="mut">${fieldTitle(g, name)}.</span> ${g.s(old[name])}</p>`);
		return `${html}<div class="oldbar" role="status">${t("asBeforeAt", g.at(plant.past[n]![0]))}<button class="btn" ${press("old", `${plant.id}|${n}`)}>${t("backToNow")}</button></div><p class="kv"><span class="mut">${t("title")}.</span> ${g.s(old.title)}</p><p class="kv"><span class="mut">${t("state")}.</span> ${t(old.state)}${old.due ? `, ${short(old.due)}` : ""}</p>${facts.join("")}${history(g, plant)}</article>`;
	}

	const day = g.dayOf(plant);
	const own = plant.due !== undefined && plant.due !== day ? plant.due : undefined;
	const said = [
		plant.raised && t("youFirst"),
		day !== null && t(gap(today(), day) < 0 ? "itsDayWas" : "hasDay", g.day(day)),
		own !== undefined && (day !== null ? t("ownDay", g.day(own)) : t(gap(today(), own) < 0 ? "itsDayWas" : "itsDay", g.day(own))),
		plant.last && t("lastTouched", g.day(plant.last)),
		...Object.values(g.hand.plan).filter((plan) => plan.item === plant.id).map((plan) => t("youPlanned", g.day(plan.day))),
		g.isDone(plant.id) && t(g.hand.done[plant.id]?.sent ? "youDone" : "youDoneNotSent"),
	].filter((one) => typeof one === "string");
	html += `<p class="mut sm said">${said.join(" · ")}</p>`;
	if (!inline) html += `<div class="acts tools">${tool("note", t("note"), "a", g.writing?.plant === plant.id)}${tool("done", t(g.isDone(plant.id) ? "notDone" : "done"), "x", g.isDone(plant.id))}${tool("carry", t("giveDay"), "p")}</div>${notes(g, plant.id)}`;
	html += rules(g, plant.id);
	const next = g.listed(g.say(plant, "next"));
	if (g.editing === plant.id) html += editForm(g, plant);
	else if (inline || deep) html += field(g, plant, "purpose") + field(g, plant, "next");
	else if (next !== "") html += `<p class="kv">${esc(next.length > GLANCE ? `${next.slice(0, GLANCE)}…` : next)}</p>`;
	html += (g.world.asksOf.get(plant.id) ?? []).map((one) => ask(g, one, inline || deep)).join("");
	if (g.hand.place === "free") html += `<div class="acts"><button class="btn" ${press("give", plant.id)}>${t("givePlace")}</button></div>`;
	const past = look.open[`h:${plant.id}`] === true;
	if (past) html += `<h3>${t("whatChanged")}</h3>${history(g, plant)}`;
	if (deep) {
		if (plant.doubt) html += `<p class="kv"><span class="mut">${t("doubt")}.</span> ${g.s(plant.doubt)}</p>`;
		html += `<h3>${t("yourJudgement")}</h3>${judgement(g, plant)}`;
		if (plant.news.length > 0) html += `<h3>${t("byAgents")}</h3>${plant.news.map((one) => report(g, one)).join("")}`;
		if (plant.story !== undefined && plant.story.length > 0)
			html += `<h3>${t("soFar")}</h3>${plant.story.map(([at, text, from]) => `<div class="ev"><time>${short(at)}</time><span>${g.s(text)} ${from ? source(g, plant, from) : ""}</span></div>`).join("")}`;
		if (plant.source) html += `<p class="kv"><span class="mut">${t("from")}.</span> ${source(g, plant, plant.source)}</p>`;
		if (plant.links?.garden !== undefined) html += `<p class="kv"><button class="lnk" ${press("garden", plant.id)}>${t("openGarden")}</button></p>`;
	}
	const more = `<button class="btn ${!inline && !deep && waiting ? "pri" : ""}" ${inline ? press("toggle", `x:${plant.id}`) : press("deep")}>${t(deep ? "less" : !inline && waiting ? "readAnswer" : "more")} ${inline ? "" : key("⏎")}</button>`;
	const rest = inline ? tool("carry", t("giveDay"), "p") : tool("edit", t("edit"), "w", g.editing === plant.id) + tool("hist", t("whatChanged"), "h", past);
	return `${html}<div class="acts foot2">${more}${rest}</div></article>`;
}
