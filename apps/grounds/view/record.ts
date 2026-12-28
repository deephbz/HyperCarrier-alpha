// The record: everything that is only to be read, in one quiet place. What was said, what changed, what agents decided,
// did and found, the rules, and what was read.
import { local, short } from "./days.ts";
import type { Ground } from "./ground.ts";
import { esc, press } from "./html.ts";
import { ask, report, rule } from "./pieces.ts";
import { isAsk, type Report } from "./world.ts";

const LOGS = 40;

function section(g: Ground, id: string, title: string, count: string | number, body: () => string, open = false): string {
	const name = `r:${id}`;
	const on = g.look.open[name] ?? open;
	return `<section class="fd"><button class="name rs" ${press("fold", `${name}|${on ? "" : "1"}`, `rs:${id}`)} aria-expanded="${on}"><i class="tw"></i><b>${title}</b><span class="sy">${count || g.t("none")}</span></button>${on ? `<div class="un rb">${body()}</div>` : ""}</section>`;
}
function askLine(g: Ground, one: Report): string {
	const plant = g.plantOfAsk(one);
	return `<div>${ask(g, one, false)}${plant === undefined ? "" : `<button class="lnk sm" ${press("jump", plant, `al${one.id}`)}>${g.t("openAsk")}</button>`}</div>`;
}
type LogRow = Ground["world"]["logs"][number];
function about(g: Ground, log: LogRow): string {
	const cut = log.target.indexOf(":");
	const [kind, id] = [log.target.slice(0, cut), log.target.slice(cut + 1)];
	const plant = kind === "item" ? g.plant(id) : undefined;
	if (plant !== undefined) return `<button ${press("jump", plant.id, `rl${log.n}`)}>${g.s(plant.title)}</button>`;
	return `<span class="mut">${kind === "area" ? esc(g.fieldName(id)) : kind === "rule" ? g.t("aRule") : ""}</span>`;
}
const logRow = (g: Ground, log: LogRow, whole: boolean) =>
	`<li class="${whole && log.at > g.seenAt() ? "fresh" : ""}"><time class="num">${g.at(log.at)}</time><div>${about(g, log)}<p>${g.s(log.change)}</p>${whole && log.why ? `<p class="mut">${g.t("because", g.s(log.why))}</p>` : ""}${whole && g.writes ? `<button class="lnk sm" ${press("undo-change-of", log.rev, `ur${log.n}`)}>${g.t("takeBack")}</button>` : ""}</div></li>`;

export function recordView(g: Ground): string {
	const { t, world, look, hand } = g;
	const poured = Object.values(hand.sent);
	const news = g.newCount();
	const dumps = () => {
		const waiting = poured.map((one) => `<li><time class="num">${g.at(local(one.at))}</time><div><p>${g.s(one.text)}</p><p class="mut">${t(one.sent === undefined ? "notReached" : "notSorted0")}</p></div></li>`);
		const sorted = world.dumps.map((dump) => {
			const changes = world.logs.filter((log) => log.via === `dump:${dump.id}`);
			const open = look.dump === dump.id;
			return `<li data-dump="${esc(dump.id)}"><time class="num">${g.at(local(dump.at))}</time><div><p>${dump.words ? g.s(dump.words) : `<span class="mut">${t("erased")}</span>`}</p><p class="mut">${g.s(dump.reply)}</p>${changes.length === 0 ? "" : `<button class="lnk" ${press("dump-of", dump.id)}>${t(open ? "hideChanged" : "whatItChanged")}</button>`}${open ? `<ol class="hist">${changes.map((log) => logRow(g, log, false)).join("")}</ol>` : ""}</div></li>`;
		});
		return `<ol class="hist">${waiting.join("")}${sorted.join("")}</ol>`;
	};
	const answered = world.asks.filter((one) => !g.isOpen(one));
	const orphans = world.asks.filter((one) => g.plantOfAsk(one) === undefined);
	const reports = (["decided", "done", "found"] as const).map((kind) => {
		const all = world.entries.filter((one) => one.kind === kind);
		const fresh = all.filter((one) => g.isNew(one)).length;
		return section(g, kind, t(`${kind}Title`), all.length === 0 ? 0 : `${all.length}${fresh > 0 ? `, ${t("newCount", fresh)}` : ""}`, () => all.map((one) => report(g, one)).join(""));
	});
	const lanes = () =>
		world.lanes.map((lane) => {
			const id = `l:${lane.id}`;
			const own = world.entries.filter((one) => one.lane === lane.id);
			const open = look.open[id] === true;
			return `<div class="rep"><button class="rh" ${press("toggle", id)} aria-expanded="${open}"><span class="t">${esc(lane.name)}</span><span class="mut sm">${lane.at ? g.at(lane.at) : ""}</span></button><p class="mut">${g.s(lane.doing)}</p>${open ? `<div class="un">${own.filter(isAsk).map((one) => askLine(g, one)).join("")}${own.filter((one) => !isAsk(one)).map((one) => report(g, one)).join("")}</div>` : ""}</div>`;
		}).join("");
	const ruleList = () => world.rules.map((one) => (one.scope === "all" ? "" : `<p class="mut sm">${g.s(world.fieldOf.get(one.scope)?.name ?? g.plant(one.scope)?.title ?? one.scope)}</p>`) + rule(g, one)).join("");
	const sources = () => world.sources.map((one) => `<p class="kv"><b>${g.s(one.name)}.</b> ${one.read_to ? t("readTo", readTo(g, one.read_to)) : ""}<span class="mut">${g.s(one.gap)}</span></p>`).join("");
	const logs = () => `<ol class="hist">${world.logs.slice(0, look.open.allr ? undefined : LOGS).map((log) => logRow(g, log, true)).join("")}</ol>${look.open.allr || world.logs.length <= LOGS ? "" : `<button class="lnk sm" ${press("toggle", "allr")}>${t("earlierCount", world.logs.length - LOGS)}</button>`}`;
	return `<div class="ol"><div class="olhead"><b class="rt">${t("record")}</b><span class="mut">${t("changed", world.made ? g.at(world.made) : t("never"))}</span>${news > 0 ? `<span class="new">${t("newSince", news)} <button class="lnk" ${press("seen")}>${t("markRead")}</button></span>` : ""}</div>${[
		section(g, "said", t("youSaid"), poured.length > 0 ? t("dumpsWaiting", world.dumps.length, poured.length) : world.dumps.length, dumps, true),
		section(g, "log", t("whatChanged"), world.logs.length, logs),
		section(g, "told", t("answeredTitle"), answered.length, () => answered.map((one) => askLine(g, one)).join("")),
		orphans.length === 0 ? "" : section(g, "lone", t("orphans"), orphans.length, () => orphans.map((one) => ask(g, one, true)).join(""), true),
		...reports,
		section(g, "lanes", t("keepers"), world.lanes.length, lanes),
		section(g, "rules", t("yourRules"), world.rules.length, ruleList),
		section(g, "src", t("sources"), world.sources.length, sources),
	].join("")}</div>`;
}
const readTo = (g: Ground, moment: string) => (moment.length > 10 ? g.at(local(moment.replace(" ", "T"))) : short(moment));
