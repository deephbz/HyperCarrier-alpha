// One Mile at a Time: at most three long roads, the week behind each and the steps ahead, and where time went.
import { add, dayName, days, firstOf, monday, short, span, today, written } from "./days.ts";
import type { Ground, Road } from "./ground.ts";
import { esc, press } from "./html.ts";
import { bar } from "./calendar.ts";

const proposals = (g: Ground, road: Road) => {
	const plants = [...new Set([...(road.lead === undefined ? [] : [road.lead]), ...road.strands.flatMap(([, ids]) => ids)])].flatMap((id) => g.plant(id) ?? []).filter((plant) => plant.state !== "stop");
	const asks = [...new Set(plants.flatMap((plant) => g.openAsks(plant.id)))];
	return [
		...asks.map((ask) => ({ id: g.plantOfAsk(ask)!, text: ask.title + (ask.time ? `, ${ask.time}` : "") })),
		...plants.filter((plant) => plant.next).map((plant) => ({ id: plant.id, text: plant.next!.split(/[。；]|[.;]\s/)[0]! })),
	];
};
export const stoneOn = (g: Ground, road: string, day: string) => Object.values(g.hand.plan).find((plan) => plan.lane === road && plan.item === undefined && plan.day === day);

function stepLine(g: Ground, road: Road, week: string): string {
	const { t } = g;
	const id = `${road.id}:${week}`;
	const own = g.hand.steps[id];
	if (g.stepEdit === id) return `<input type="text" data-step="${esc(id)}" data-f="stepin" value="${esc(g.stepText ?? own ?? "")}" aria-label="${t("oneStepFor", esc(road.name))}" placeholder="${t("stepPlaceholder")}">`;
	if (own) return `<button class="step" ${press("step-edit", id)}>${esc(own)}</button>`;
	const all = proposals(g, road);
	const one = all[(g.alt[road.id] ?? 0) % (all.length || 1)];
	if (one === undefined) return `<button class="step prop" ${press("step-edit", id)}>${t("writeStep")}</button>`;
	const take = `${id}|${one.text}`;
	return `<button class="step prop" ${press("step-take", take)} data-tip="step:${esc(one.id)}"><span>${t("proposedStep", g.s(one.text))}</span></button><span class="sm ways"><button class="lnk" ${press("step-take", take, `take${id}`)}>${t("takeIt")}</button>${all.length > 1 ? `<button class="lnk" ${press("step-alt", road.id)}>${t("another")}</button>` : ""}<button class="lnk" ${press("step-edit", id, `own${id}`)}>${t("myWords")}</button></span>`;
}

const label = (g: Ground, road: Road, day: string, what: string) => `${esc(road.name)}, ${dayName(day)} ${short(day)}: ${what}`;
/** A day behind, or in the month: whether something was found of it. */
function small(g: Ground, road: Road, day: string): string {
	const { t } = g;
	const found = g.traces([day]).road[road.id];
	const did = g.hand.did[`${road.id}:${day}`];
	const step = stoneOn(g, road.id, day);
	const ahead = day > today();
	const what = ahead ? t(step ? "planned" : "free") : did ? t("youDid") : found ? t("traceFound") : t("unknownDay");
	return `<button class="sd${did ? " me" : ""}${day === today() ? " today" : ""}" ${press(ahead ? "stone" : "did", `${road.id}|${day}`)} data-day="${day}" data-lane="${esc(road.id)}" ${found || did ? "data-t" : ""} ${step ? `data-e="${step.e}"` : ""} data-tip="tr:${esc(road.id)}|${day}" aria-label="${label(g, road, day, what)}"></button>`;
}
/** A day ahead: its step. */
function big(g: Ground, road: Road, day: string): string {
	const step = stoneOn(g, road.id, day);
	return `<button class="st${day === today() ? " today" : ""}" ${press("stone", `${road.id}|${day}`)} data-day="${day}" data-lane="${esc(road.id)}" ${step ? `data-e="${step.e}"` : ""} data-tip="st" aria-label="${label(g, road, day, g.t(step === undefined ? "noStep" : step.e === 1 ? "lightStep" : "deepStep"))}"></button>`;
}
const strands = (g: Ground, road: Road) => {
	const some = road.strands.flatMap(([name, ids]) => {
		const plants = ids.flatMap((id) => g.plant(id) ?? []);
		if (plants.length === 0) return [];
		const last = plants.map((plant) => plant.last ?? "").sort().at(-1)!;
		return [`<button class="${plants.every((plant) => g.isQuiet(plant)) ? "old" : ""}" ${press("item", plants[0]!.id, `strand:${road.id}${name}`)} data-tip="strand:${last}">${esc(name)}</button>`];
	});
	return `<div class="strands">${some.join("")}</div>`;
};

/** Where the words of these days went, in a sentence. */
function behindSay(g: Ground, on: readonly string[], when: string): string {
	const { t } = g;
	const { all, rest, inRest } = g.traces(on);
	if (all === 0) return t("noTraces", when);
	const share = (n: number) => `<b>${Math.round((100 * n) / all)}%</b>`;
	const mixed = rest.chief ?? 0;
	const passing = Object.entries(rest).filter(([id]) => g.hand.worth[id] === 1).reduce((sum, [, n]) => sum + n, 0);
	const unjudged = Object.entries(rest).filter(([id]) => !g.hand.worth[id]).reduce((sum, [, n]) => sum + n, 0);
	return t("wentTo", share(all - inRest), when, share(inRest - mixed)) + (mixed > 0 ? t("wentMixed", share(mixed)) : "") + "." + (passing > 0 ? ` ${t("wentPassing", share(passing))}` : "") + (passing > 0 && unjudged > 0 ? ` ${t("wentUnjudged", share(unjudged))}` : "");
}
function aheadSay(g: Ground, roads: readonly Road[], on: readonly string[]): string {
	const { t } = g;
	const others = t("otherThings", on.reduce((sum, day) => sum + (g.dated().get(day) ?? []).filter((one) => one.shown !== "stop").length, 0));
	const steps = roads.map((road) => ({ road, plans: Object.values(g.hand.plan).filter((plan) => plan.lane === road.id && on.includes(plan.day)) })).filter(({ plans }) => plans.length > 0);
	if (steps.length === 0) return `${t("noStepsYet")} ${others}`;
	return `${t("ahead", steps.map(({ road, plans }) => t("stepsFor", plans.length, esc(road.name), plans.filter((plan) => plan.e === 2).length)).join(", "))} ${others}`;
}

export function mileView(g: Ground): string {
	const { t } = g;
	const { mode, day } = g.look.mile;
	const roads = g.roads();
	if (roads.length === 0) return `<div class="mile"><h2>${t("mile")}</h2><p class="say">${t("noRoads")}</p>${quiet(g)}</div>`;
	const now = today();
	const week = monday(day);
	const inMonth = mode === "month";
	const [ahead, back] = [days(week, 7), days(add(week, -7), 7)];
	const first = firstOf(day);
	const weeks: string[] = [];
	if (inMonth) for (let one = monday(first); one < firstOf(add(first, 32)); one = add(one, 7)) weeks.push(one);
	const past = (inMonth ? weeks.flatMap((one) => days(one, 7)) : back).filter((one) => one <= now);
	const next = week === add(monday(now), 7);
	const title = inMonth ? written(day, { month: "long", year: "numeric" }) : (week === monday(now) ? t("thisWeek") : next ? t("nextWeek") : "") + span(week, add(week, 6));
	const said = past.length > 0 ? behindSay(g, past, t(inMonth ? "inThisMonth" : next ? "inThisWeek" : "inWeekBefore")) : t("nothingBehind");
	const blocks = (cells: readonly string[]) => `<div class="blk" data-css="--b:${weeks.length}">${cells.join("")}</div>`;
	const letters = back.map((one) => `<span class="${one === now ? "now0" : ""}">${dayName(one)[0]}</span>`).join("");
	const names = ahead.map((one) => `<span class="${one === now ? "now0" : ""}">${dayName(one)} ${+one.slice(8)}</span>`).join("");
	const heads = inMonth
		? blocks(weeks.map((one) => `<button class="cap" ${press("week", one)}>${span(one, add(one, 6))}</button>`))
		: `<div class="bh"><div><b>${t("behindTitle")}</b><div class="dh">${letters}</div></div></div><div><b>${t("aheadTitle")}</b><div class="dh">${names}</div></div>`;
	let html = `<div class="mile${inMonth ? " mon" : ""}">${bar(g, title, "mile", ["week", "month"])}<p class="say">${g.hasTraces() ? said : ""}${inMonth ? "" : ` ${aheadSay(g, roads, ahead)}`}</p><div class="lane head"><div></div>${heads}</div>`;
	roads.forEach((road, n) => {
		const ends = g.world.slots[n]?.ends === true;
		const back0 = `<button class="lnk sm" ${press("unfree")}>${t("bringBack", esc(g.world.slots[n]?.name ?? ""))}</button>`;
		if (road.free) {
			html += `<section class="lane l2" data-css="--k:var(--mut)"><div><h2>${t("freePlace")}</h2><p class="mut">${t("freeHint")}</p>${back0}</div></section>`;
			return;
		}
		const free = !ends ? "" : road.given ? back0 : `<button class="lnk sm" ${press("free")} data-tip="free">${t("finishedFree")}</button>`;
		const body = inMonth
			? blocks(weeks.map((one) => `<div><div class="road behind">${days(one, 7).map((each) => small(g, road, each)).join("")}</div><div class="cap">${esc(g.hand.steps[`${road.id}:${one}`])}</div></div>`))
			: `<div class="bh" data-l="${t("behindTitle")}"><div class="road behind">${back.map((one) => small(g, road, one)).join("")}</div></div><div class="road">${ahead.map((one) => big(g, road, one)).join("")}</div><div class="stepw">${stepLine(g, road, week)}</div>`;
		html += `<section class="lane l${Math.min(2, n)}" data-css="--k:var(--road${Math.min(2, n)})" data-lanes="${esc(road.id)}"><div><h2 data-tip="words:${n}">${esc(road.name)}</h2>${strands(g, road)}${free}</div>${body}</section>`;
	});
	html += everythingElse(g, inMonth ? { weeks } : { back, ahead });
	if (past.length > 0) html += whereItWent(g, roads, past);
	return `${html}${quiet(g)}</div>`;
}

function everythingElse(g: Ground, shown: { weeks: readonly string[] } | { back: readonly string[]; ahead: readonly string[] }): string {
	const { t } = g;
	const most = Math.max(1, ...days(add(today(), -28), 29).map((day) => g.traces([day]).inRest));
	const bars = (on: readonly string[]) => `<div class="bars">${on.map((day) => { const n = g.traces([day]).inRest; return `<i data-css="height:${Math.min(100, Math.round((100 * n) / most))}%${n > 0 ? "" : ";opacity:.3"}" data-tip="bar:${day}"></i>`; }).join("")}</div>`;
	const inMonth = "weeks" in shown;
	const count = (day: string) => (g.dated().get(day) ?? []).filter((one) => one.shown !== "stop").length;
	const body = inMonth
		? `<div class="blk" data-css="--b:${shown.weeks.length}">${shown.weeks.map((one) => bars(days(one, 7))).join("")}</div>`
		: `<div class="bh" data-l="${t("behindTitle")}">${bars(shown.back)}</div><div class="dts">${shown.ahead.map((day) => `<button ${press("to-day", day)} class="num" aria-label="${t("thingsHave", count(day), short(day))}">${count(day) || '<span class="mut">·</span>'}</button>`).join("")}</div>`;
	return `<section class="lane rest"><div><h2 class="h17">${t("everythingElse")}</h2><p class="mut sm">${t(inMonth ? "elseMonth" : "elseWeek")}</p></div>${body}</section>`;
}

function whereItWent(g: Ground, roads: readonly Road[], on: readonly string[]): string {
	const { t } = g;
	const { all, road, rest } = g.traces(on);
	if (all === 0) return "";
	const others = Object.entries(rest).sort((a, b) => b[1] - a[1]);
	const most = Math.max(...Object.values(rest));
	const second = g.world.slots[1];
	const parts = [...roads.filter((one) => road[one.id]).map((one) => [one.name, road[one.id]!, g.roadColor(one.id)] as const), ...others.map(([id, n]) => [g.sourceName(id), n, "color-mix(in srgb,var(--rest) 55%,var(--bg))"] as const)];
	const rows = others.map(([id, n]) => {
		const name = esc(g.sourceName(id));
		const worth = [1, 2, 3].map((x) => `<button ${press("worth", `${id}|${x}`)} class="${g.hand.worth[id] === x ? "set" : ""}" aria-pressed="${g.hand.worth[id] === x}">${t("judged", "value", x)}</button>`);
		const count = second === undefined || !g.world.fieldOf.has(id) ? '<span class="cnt"></span>' : `<button class="lnk sm cnt" ${press("belong", id)}>${t("countAs", esc(second.name))}</button>`;
		return `<span>${name}</span><span class="b" data-css="width:${(100 * n) / most}%"></span><span class="r num mut">${n}</span><span class="seg" role="group" aria-label="${t("valueOf", name)}">${worth.join("")}</span>${count}`;
	});
	const counted = Object.keys(g.hand.belongs);
	return `<section class="sec"><h3>${t("whereWent", span(on[0]!, on.at(-1)!))}</h3><div class="share">${parts.map(([name, n, color]) => `<i data-css="flex:${n};--k:${color}" data-tip="seg:${esc(name)}|${n}"></i>`).join("")}</div><div class="led">${rows.join("")}</div>${counted.length === 0 ? "" : `<p class="sm mut">${t("countedAs", esc(second?.name))} ${counted.map((id) => `<button class="lnk" ${press("belong", id)}>${t("putBackOf", esc(g.sourceName(id)))}</button>`).join(" ")}</p>`}<p class="mut sm">${t("tracesAre")}</p></section>`;
}

/** Open plants nobody touched for weeks, three at a time: rest, keep, or give a day. */
function quiet(g: Ground): string {
	const { t } = g;
	const old = g.world.plants.filter((plant) => plant.kind === "project" && (plant.state === "go" || plant.state === "idea") && g.isQuiet(plant) && !g.hand.quiet[plant.id]).sort((a, b) => a.last!.localeCompare(b.last!));
	const cards = old.slice(0, 3).map((plant) => `<div><button ${press("item", plant.id, `old:${plant.id}`)}><b>${g.s(plant.title)}</b></button><p class="mut sm">${esc(g.fieldName(plant.area))}, ${t("last", short(plant.last!))}</p><div class="acts"><button class="btn" ${press("quiet", `${plant.id}|rest`)}>${t("letRest")}</button><button class="btn" ${press("quiet", `${plant.id}|keep`)}>${t("keepOpen")}</button><button class="btn" ${press("carry", plant.id, `oldp:${plant.id}`)}>${t("giveDay")}</button></div></div>`);
	return `<section class="sec"><h3>${t("quietTitle")}</h3><p class="mut">${t("quietSay", old.length)}</p><div class="old3">${cards.join("")}</div></section>`;
}
