// The map: every Field keeps its place, and every project its seat on the rim. The card beside it shows a Field, or the
// asks when nothing is chosen.
import { gap, today } from "./days.ts";
import { type Ground, ORDER } from "./ground.ts";
import { esc, press } from "./html.ts";
import { askRow, fold, key, mark, notes, report, row, rules } from "./pieces.ts";
import type { Field } from "./world.ts";

const CORNERS = [[50, 0], [100, 25], [100, 75], [50, 100], [0, 75], [0, 25]] as const;
const SEATS = 24;
const FOG_DAYS = 21;
/** The `n`-th project's seat, in percent of the tile: once round the rim, then an inner ring. */
function seat(n: number): readonly [number, number] {
	const reach = n < SEATS ? 0.8 : 0.62;
	const at = n % SEATS;
	const side = Math.floor(at / 4);
	const part = ((at % 4) + 0.5) / 4;
	const [ax, ay] = CORNERS[side]!;
	const [bx, by] = CORNERS[(side + 1) % 6]!;
	return [50 + (ax + (bx - ax) * part - 50) * reach, 50 + (ay + (by - ay) * part - 50) * reach];
}

/** Rows of tiles, each shifted half a tile against the last, as wide and as high as the Fields need; in percent. */
export function grid(fields: readonly Field[]) {
	const rows = Math.max(1, ...fields.map((field) => field.row + 1));
	// The row with the most tiles starts at the edge; the others stand half a tile in.
	const most = [...Array(rows).keys()].map((n) => Math.max(0, ...fields.filter((field) => field.row === n).map((field) => field.col + 1)));
	const widest = most.indexOf(Math.max(...most));
	const shift = (n: number) => ((n - widest) % 2 === 0 ? 0 : 0.5);
	const columns = Math.max(1, ...most.map((n, at) => n + shift(at)));
	const width = 100 / columns;
	// A tile is as high as 2/√3 of its width; rows overlap by a quarter.
	const high = 0.75 * (rows - 1) + 1;
	const at = (field: Field): readonly [number, number] => [(field.col + shift(field.row)) * width, ((field.row * 0.75) / high) * 100];
	return { at, width, height: 100 / high, ratio: columns / (high * 1.1547), columns };
}

export const keyFor = (n: number) => (n < 9 ? String(n + 1) : `⇧${n - 8}`);

export function mapView(g: Ground): string {
	const { t, world, look } = g;
	const here = look.item === null ? look.area : g.plant(look.item)?.area;
	const { at, width, height, ratio, columns } = grid(world.fields);
	const tiles = world.fields.map((field, n) => {
		const [x, y] = at(field);
		const waits = g.waitsIn(field.id);
		const last = g.lastIn(field.id);
		const seats = g.plantsIn(field.id).filter((plant) => plant.kind === "project").map((plant, k) => {
			const [sx, sy] = seat(k);
			return `<span class="seat${g.isQuiet(plant) ? " old" : ""}${plant.raised ? " first" : ""}${look.item === plant.id ? " hot" : ""}" data-css="left:${sx.toFixed(2)}%;top:${sy.toFixed(2)}%" data-seat="${esc(plant.id)}">${mark(g, g.shown(plant))}</span>`;
		});
		const asks = waits === 0 ? "" : t("asks", waits);
		return `<button class="hex${last !== "" && gap(last, today()) > FOG_DAYS ? " fog" : ""}" data-css="left:${x}%;top:${y}%;width:${width}%;height:${height}%;--t:var(--t${field.row % 3})" ${press("area", field.id, `hex:${field.id}`)} data-tip="area:${esc(field.id)}" aria-pressed="${here === field.id}" aria-label="${esc(field.name)}${asks && `, ${asks}`}"><i></i>${seats.join("")}<span class="c"><b class="${g.plantsIn(field.id).some((plant) => g.isFresh(plant)) ? "nf" : ""}">${esc(field.name)}</b>${asks && `<span class="w">${asks}</span>`}<kbd>${keyFor(n)}</kbd></span></button>`;
	});
	const fresh = g.newCount();
	return `<div class="map" data-css="--ratio:${ratio.toFixed(4)};--widest:${Math.round(columns * 260)}px" role="group" aria-label="${t("mapLabel")}">${tiles.join("")}</div><div class="legend">${ORDER.map((shown) => `<span>${mark(g, shown)}${t(shown)}</span>`).join("")}<span>${t("legendPale")}</span><span>${t("legendRing")}</span></div><p class="foot"><button class="lnk" ${press("view", "record", "rec")}>${t("changed", world.made ? g.at(world.made) : t("never"))}${fresh ? `, ${t("newSince", fresh)}` : ""}</button></p>`;
}

/** The small map in the header: where one is, seen from the other views. */
export function miniMap(g: Ground): string {
	const { fields } = g.world;
	const { at, width, height, ratio } = grid(fields);
	const here = g.look.item === null ? g.look.area : g.plant(g.look.item)?.area;
	const scale = 1 / ratio;
	const w = width / 2 - 0.8;
	const h = (height * scale) / 2 - 0.8;
	const tiles = fields.map((field) => {
		const [x, y] = at(field);
		const cx = x + width / 2;
		const cy = y * scale + (height * scale) / 2;
		const points = [[cx, cy - h], [cx + w, cy - h / 2], [cx + w, cy + h / 2], [cx, cy + h], [cx - w, cy + h / 2], [cx - w, cy - h / 2]];
		return `<path data-a="area" data-v="${esc(field.id)}" class="${here === field.id ? "on" : ""}" d="M${points.map((point) => point.map((n) => n.toFixed(1)).join(" ")).join("L")}z"><title>${esc(field.name)}</title></path>${g.waitsIn(field.id) ? `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="2.6"/>` : ""}`;
	});
	return `<svg class="g-mini" viewBox="0 0 100 ${(100 * scale).toFixed(1)}" role="img" aria-label="${g.t("smallMap")}" data-a="mini">${tiles.join("")}</svg>`;
}

export function fieldCard(g: Ground, field: Field): string {
	const { t } = g;
	const all = g.plantsIn(field.id);
	const asking = (id: string) => id === "you" || id === "yet";
	const small = all.filter((plant) => plant.kind !== "project");
	const quiet = small.filter((plant) => !asking(g.shown(plant))).sort((a, b) => (g.dayOf(a) ?? "9").localeCompare(g.dayOf(b) ?? "9"));
	const groups = ORDER.map((shown) => {
		const list = all.filter((plant) => g.shown(plant) === shown && (plant.kind === "project" || asking(shown)));
		const title = shown === "you" ? t("asksTitle") : shown === "yet" ? t("asksLater") : t(shown);
		return list.length === 0 ? "" : `<h3>${title}</h3>${list.map((plant) => row(g, plant)).join("")}`;
	});
	const reports = g.world.reports.filter((one) => one.items.some((id) => g.plant(id)?.area === field.id));
	const last = g.lastIn(field.id);
	return `<article class="card"><div class="top">${last === "" ? "" : t("lastTouchedTitle", g.day(last))}<button class="close" ${press("back")} aria-label="${t("close")}">×</button></div><h2>${esc(field.name)}</h2><p class="mut">${g.s(field.line)}</p><div class="acts tools"><button class="btn" ${press("note", `f:${field.id}`)}>${t("note")} ${key("a")}</button></div>${notes(g, `f:${field.id}`)}${field.raised ? `<p class="mut sm">${t("fieldFirst")}</p>` : ""}${rules(g, field.id)}${groups.join("")}${fold(g, `sm:${field.id}`, t("smallMatters", quiet.length), quiet.map((plant) => row(g, plant)))}${fold(g, `dn:${field.id}`, t("reportsIn", reports.length), reports.map((one) => report(g, one)))}</article>`;
}

/** The asks: what stands beside the map while nothing is chosen. */
export function asksCard(g: Ground): string {
	const { t } = g;
	const waits = g.waits();
	const of = (when: string) => waits.filter((one) => g.when(one) === when).map((one) => askRow(g, one));
	const now = of("now");
	const [later, calm, told] = [of("later"), of("calm"), g.world.asks.filter((one) => !g.isOpen(one)).map((one) => askRow(g, one))];
	return `<article class="card"><h2>${t(now.length > 0 ? "asksTitle" : "noAsks")}</h2>${now.join("")}${fold(g, "f:later", t("asksForLater", later.length), later)}${fold(g, "f:calm", t("asksNoDay", calm.length), calm)}${fold(g, "f:told", t("answered", told.length), told)}</article>`;
}
