// The calendar: only what has a day. A month, a week with hours, one day; on a narrow page the week is a list of days.
import { add, clock, dayName, days, firstOf, gap, minutesNow, monday, short, span, today, written } from "./days.ts";
import type { Dated, Ground } from "./ground.ts";
import type { Plan } from "./hand.ts";
import { esc, press } from "./html.ts";
import { key, mark } from "./pieces.ts";

const FROM_HOUR = 7;
const HOURS = 17;
const IN_CELL = 4;
const dim = (g: Ground, plant: string) => (g.look.area !== null && g.look.item === null && g.plant(plant)?.area !== g.look.area ? " dim" : "");

const chip = (g: Ground, one: Dated) =>
	`<button class="chip${one.shown === "stop" ? " stop0" : ""}${dim(g, one.id)}" ${one.ask === undefined ? press("item", one.id, `chip:${one.id}`) : press("ask", one.ask, `chip:${one.ask}`)} data-drag="${esc(one.id)}" aria-current="${g.look.item === one.id}" title="${g.s(one.title)}">${mark(g, one.shown)}<span>${g.s(one.title)}</span></button>`;
function planChip(g: Ground, plan: Plan, hours = true): string {
	const at = hours ? plan.at : undefined;
	const title = g.s(g.planTitle(plan));
	const where = at === undefined ? "" : `;top:calc(${(at / 60 - FROM_HOUR).toFixed(3)}*var(--hh));height:calc(${(plan.len ?? 60) / 60}*var(--hh))`;
	return `<button class="chip plan${plan.item === undefined ? "" : dim(g, plan.item)}" data-css="--k:${plan.lane === undefined ? "var(--mut)" : g.roadColor(plan.lane)}${where}" ${press("plan", plan.id)} data-drag="plan:${esc(plan.id)}" title="${g.t("plannedTitle", title)}"><i class="d" data-css="background:var(--k)"></i><span>${at === undefined ? "" : `${clock(at)} `}${title}</span></button>`;
}
const head = (day: string, at: string) => `<div class="dayh${day === today() ? " today" : ""}${day === at ? " cur" : ""}">${dayName(day)} <button class="dn num" ${press("day", day)}>${+day.slice(8)}</button></div>`;

export function bar(g: Ground, title: string, what: "cal" | "mile", modes: readonly ("day" | "week" | "month")[]): string {
	const { t } = g;
	const now = g.look[what].mode;
	return `<div class="bar"><h2>${esc(title)}</h2><button class="ic" ${press("step", `${what}|-1`)} aria-label="${t("beforeLabel")}">‹</button><button class="ic" ${press("step", `${what}|1`)} aria-label="${t("afterLabel")}">›</button><button class="tool" ${press("today", what)}>${t("todayButton")}</button><span class="sp"></span><span class="seg" role="group" aria-label="${t("span")}">${modes.map((mode) => `<button ${press("mode", `${what}|${mode}`)} class="${now === mode ? "set" : ""}" aria-pressed="${now === mode}">${t(mode)}</button>`).join("")}</span></div>`;
}

export function calendarView(g: Ground): string {
	const { t } = g;
	const { mode, day } = g.look.cal;
	const title = mode === "month" ? written(day, { month: "long", year: "numeric" }) : mode === "week" ? span(monday(day), add(monday(day), 6)) : written(day, { weekday: "long", day: "numeric", month: "long" });
	const body = mode === "month" ? month(g, day) : mode === "week" && g.narrow ? weekList(g, day) : withHours(g, mode === "week" ? g.week(day) : [day], day);
	return `${bar(g, title, "cal", ["day", "week", "month"])}${body}<p class="foot">${g.carry !== null ? "" : `${t("onlyDays")} <span class="long">${t("dragHint", key("p"))}</span>`}</p>`;
}

function month(g: Ground, at: string): string {
	const start = monday(firstOf(at));
	const end = add(firstOf(add(firstOf(at), 32)), -1);
	const dated = g.dated();
	const cells = days(start, Math.ceil((gap(start, end) + 1) / 7) * 7).map((day) => {
		const chips = [...g.plansOn(day).map((plan) => planChip(g, plan, false)), ...(dated.get(day) ?? []).map((one) => chip(g, one))];
		const full = chips.length > IN_CELL;
		return `<div class="cell${day.slice(0, 7) !== at.slice(0, 7) ? " out" : ""}${day === today() ? " today" : ""}${day === at ? " cur" : ""}" data-day="${day}" role="group" aria-label="${short(day)}"><button class="dn num" ${press("day", day)}>${+day.slice(8)}</button><div class="cs">${chips.slice(0, full ? IN_CELL - 1 : IN_CELL).join("")}</div>${full ? `<button class="more" ${press("day", day, `more${day}`)}>${g.t("moreCount", chips.length - IN_CELL + 1)}</button>` : ""}</div>`;
	});
	return `<div class="month">${g.week(at).map((day) => `<div class="h">${dayName(day)}</div>`).join("")}${cells.join("")}</div>`;
}

const allDay = (g: Ground, day: string, plans: readonly Plan[]) => `<div class="all" data-day="${day}">${plans.map((plan) => planChip(g, plan, false)).join("")}${(g.dated().get(day) ?? []).map((one) => chip(g, one)).join("")}</div>`;
const weekList = (g: Ground, at: string) => `<div class="wk w7">${g.week(at).map((day) => head(day, at) + allDay(g, day, g.plansOn(day))).join("")}</div>`;

function withHours(g: Ground, shown: readonly string[], at: string): string {
	const now = minutesNow();
	const hours = Array.from({ length: HOURS - 1 }, (_, n) => `<span data-css="top:calc(${n + 1}*var(--hh))" class="num">${n + 1 + FROM_HOUR}:00</span>`);
	const columns = shown.map((day) => {
		const line = day === today() && now > FROM_HOUR * 60 ? `<div class="now" data-css="top:calc(${(now / 60 - FROM_HOUR).toFixed(2)}*var(--hh))"></div>` : "";
		return `<div class="col" data-day="${day}" data-grid="1">${g.plansOn(day).filter((plan) => plan.at !== undefined).map((plan) => planChip(g, plan)).join("")}${line}</div>`;
	});
	return `<div class="wk w${shown.length}" data-css="grid-template-columns:52px repeat(${shown.length},minmax(0,1fr))"><div></div>${shown.map((day) => head(day, at)).join("")}<div class="all g0"></div>${shown.map((day) => allDay(g, day, g.plansOn(day).filter((plan) => plan.at === undefined))).join("")}<div class="hrs g0">${hours.join("")}</div>${columns.join("")}</div>`;
}
/** The time of day a point in an hour column means, to the half hour. */
export function timeAt(column: HTMLElement, y: number): number | undefined {
	if (column.dataset.grid === undefined) return undefined;
	const box = column.getBoundingClientRect();
	return FROM_HOUR * 60 + Math.max(0, Math.min(2 * HOURS - 2, Math.floor(((y - box.top) / box.height) * 2 * HOURS))) * 30;
}
