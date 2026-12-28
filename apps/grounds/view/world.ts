// The facts as the views read them: lists in their lasting order, and who belongs to whom. Nothing here knows what the
// person did, or draws anything.
import type { Area, Dump, Entry, Item, Lane, Log, Meta, Rule, Slot, Source, State, Traces } from "../contract.ts";
import { local } from "./days.ts";

type WithId<T> = T & { readonly id: string };
export type Field = WithId<Area>;
/** `past` in the reader's zone: `[moment, why, { field: value before }]`. */
export type Plant = WithId<Omit<Item, "past" | "state">> & {
	readonly state: State;
	readonly past: readonly (readonly [string, string, Readonly<Record<string, string>>])[];
	/** What agents decided, did or found about it. */
	readonly news: readonly Report[];
	/** Minutes its ask takes, as the ask says. */
	readonly minutes?: number;
	/** The day of the rule that puts it first. */
	readonly first?: string;
};
export type Report = WithId<Omit<Entry, "item">> & { readonly items: readonly string[] };
export type Change = { readonly at: string; readonly plant: Plant; readonly why: string; readonly was: Readonly<Record<string, string>> | null };

const NEAR_MS = 12e4;
export const isAsk = (entry: { readonly kind: string }) => entry.kind === "choose" || entry.kind === "do";
const near = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b)) < NEAR_MS;
const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export type World = ReturnType<typeof worldOf>;

export function worldOf(facts: Readonly<Record<string, unknown>>) {
	const of = <T>(kind: string) => Object.entries(facts).filter(([key]) => key.startsWith(`${kind}:`)).map(([key, value]) => ({ ...(value as T), id: key.slice(kind.length + 1) }));
	const byN = (a: { n?: number }, b: { n?: number }) => (a.n ?? 0) - (b.n ?? 0);
	const meta = facts.meta as Meta | undefined;
	const fields: Field[] = of<Area>("area").sort((a, b) => a.row - b.row || a.col - b.col);
	const rules = of<Rule>("rule").sort(byN);
	const logs = of<Log>("log").map((log) => ({ ...log, n: +log.id, at: local(log.at) })).sort((a, b) => b.n - a.n);
	const logsOf = Map.groupBy(logs, (log) => log.target);
	const entries: Report[] = of<Entry>("entry")
		.map(({ item, ...entry }) => ({ ...entry, items: [item ?? []].flat(), at: local(entry.at) }))
		.sort((a, b) => a.row - b.row || a.col - b.col || byText(a.lane, b.lane) || a.n - b.n);
	const asks = entries.filter(isAsk);
	const reports = entries.filter((entry) => !isAsk(entry));
	const ruleOf = new Map(rules.map((rule) => [rule.id, rule]));
	const raised = new Map(fields.flatMap((field) => (field.raised === undefined ? [] : [[field.id, field.raised] as const])));
	const plants: Plant[] = of<Item>("item").sort(byN).map((item) => {
		const rule = ruleOf.get(item.raised ?? (item.kind === "project" ? (raised.get(item.area) ?? "") : ""));
		const told = logsOf.get(`item:${item.id}`) ?? [];
		const minutes = asks.filter((ask) => ask.items.includes(item.id)).map((ask) => +(/(\d+)\s*(?:分钟|min)/.exec(ask.time ?? "")?.[1] ?? 0)).findLast((n) => n > 0);
		return {
			...item,
			changed: local(item.changed),
			born: local(item.born),
			past: (item.past ?? []).map(([at, was]) => [local(at), told.find((log) => near(log.at, local(at)))?.why ?? "", was] as const),
			news: reports.filter((report) => report.items.includes(item.id)),
			...(minutes === undefined ? {} : { minutes }),
			...(rule === undefined ? {} : { first: rule.date }),
		};
	});
	const plantOf = new Map(plants.map((plant) => [plant.id, plant]));
	const inField = new Map(fields.map((field) => [field.id, plants.filter((plant) => plant.area === field.id)]));
	const asksOf = new Map<string, Report[]>();
	for (const ask of asks) for (const id of ask.items) asksOf.set(id, [...(asksOf.get(id) ?? []), ask]);
	return {
		empty: meta === undefined || fields.length === 0,
		sample: meta?.sample === true,
		title: meta?.title ?? "",
		made: local(meta?.updated),
		chief: meta?.chief ?? null,
		fields, plants, entries, asks, reports, rules, logs, logsOf, inField, asksOf, plantOf,
		sources: of<Source>("source").sort(byN),
		dumps: of<Dump>("dump").sort((a, b) => byText(b.at, a.at)),
		lanes: of<Lane>("lane").map((lane) => ({ ...lane, at: local(lane.at) })).sort((a, b) => a.row - b.row || byText(a.name, b.name)),
		slots: (facts.slots as readonly Slot[] | undefined) ?? [],
		traces: (facts.traces as Traces | undefined) ?? {},
		fieldOf: new Map(fields.map((field) => [field.id, field])),
		entryOf: new Map(entries.map((entry) => [entry.id, entry])),
		rulesOf: Map.groupBy(rules, (rule) => rule.scope),
		numbers: numbered(fields, inField),
		/** What changed, newest first; a plant that is new has no before. */
		changes: plants
			.flatMap((plant): Change[] => [...plant.past.map(([at, why, was]) => ({ at, plant, why, was })), ...(plant.born ? [{ at: plant.born, plant, why: "", was: null }] : [])])
			.sort((a, b) => byText(b.at, a.at)),
	};
}

/** Numbers are places: they never follow a filter or a state. */
function numbered(fields: readonly Field[], inField: ReadonlyMap<string, readonly Plant[]>): ReadonlyMap<string, string> {
	const numbers = new Map<string, string>();
	fields.forEach((field, n) => {
		const all = inField.get(field.id) ?? [];
		const projects = all.filter((plant) => plant.kind === "project");
		numbers.set(`a:${field.id}`, `${n + 1}`);
		projects.forEach((plant, m) => numbers.set(plant.id, `${n + 1}.${m + 1}`));
		numbers.set(`s:${field.id}`, `${n + 1}.${projects.length + 1}`);
		all.filter((plant) => plant.kind !== "project").forEach((plant, m) => numbers.set(plant.id, `${n + 1}.${projects.length + 1}.${m + 1}`));
	});
	return numbers;
}
