// Erasing: what the person wants gone leaves every version of both maps, not only today's. The log keeps its place in
// time and loses its words.
import type { Dump, Entry, Item, Log, Rule, Slot } from "../contract.ts";
import type { Records } from "./step.ts";

export const GONE = "Erased at the person's word";

export type Gone = {
	readonly facts: Record<string, unknown>;
	readonly hand: Record<string, unknown>;
	/** Names of what went, to look for elsewhere. */
	readonly names: readonly string[];
	readonly erased: number;
};

/**
 * Both maps without `ids`: ids of plants, Fields' rules, sources, dumps, notes and entries (`<lane>/<id>`), or `log:<n>`.
 * Works on any version: an id that is not in it changes nothing.
 */
export function without(facts: Records, hand: Records, ids: readonly string[]): Gone {
	const gone = new Set(ids), names = new Set<string>(ids.filter((id) => !id.startsWith("log:")));
	const f: Record<string, unknown> = {}, h: Record<string, unknown> = {};
	let erased = 0;
	const name = (value: unknown) => void (typeof value === "string" && value.trim().length > 3 && names.add(value.trim()));
	const entries = new Set<string>();
	for (const [key, value] of Object.entries(facts)) {
		const [kind, id] = split(key);
		if (kind === "entry" && (gone.has(id) || [(value as Entry).item ?? []].flat().some((one) => gone.has(one)))) {
			// About several: it stays for the others, unless it was named itself.
			const left = [(value as Entry).item ?? []].flat().filter((one) => !gone.has(one));
			erased++;
			if (gone.has(id) || left.length === 0) { entries.add(id); name((value as Entry).title); }
			else f[key] = { ...(value as Entry), item: left };
		} else if (["item", "rule", "source", "dump"].includes(kind) && gone.has(id)) {
			erased++;
			name((value as Partial<Item & Rule & Dump>).title); name((value as Partial<Rule>).words);
		} else if (kind === "log") {
			const log = value as Log, [target, about] = split(log.target);
			const mine = gone.has(key) || (["item", "rule", "source", "dump", "entry"].includes(target) && gone.has(about)) || (log.via?.startsWith("dump:") && gone.has(log.via.slice(5)));
			if (mine && log.target !== "forgotten") erased++;
			f[key] = mine ? { at: log.at, target: "forgotten", change: GONE, why: "", rev: log.rev } : log;
		} else if (kind === "rule") {
			const rule = value as Rule, raises = (rule.raises ?? "").split(" ").filter((one) => one !== "" && !gone.has(one)).join(" ");
			const { raises: _old, ...rest } = rule;
			f[key] = { ...rest, ...(raises === "" ? {} : { raises }), scope: gone.has(rule.scope) ? "all" : rule.scope };
		} else if (key === "slots") f[key] = (value as Slot[]).map((slot) => ({ ...slot, strands: slot.strands.map(([strand, plants]) => [strand, plants.filter((one) => !gone.has(one))]) }));
		else f[key] = value;
	}
	for (const [key, value] of Object.entries(f)) if (value !== null && typeof value === "object" && gone.has((value as { raised?: string }).raised ?? "")) {
		const { raised: _raised, ...rest } = value as { raised?: string };
		f[key] = rest;
	}
	for (const [key, value] of Object.entries(hand)) {
		const [kind, id] = split(key);
		const about = value as { plant?: string | null; item?: string; id?: string } | null;
		// `draft:edit` and `draft:note` name their plant in themselves.
		const mine = (kind === "draft" && gone.has(about?.id ?? "")) || gone.has(id) || entries.has(id) || gone.has(id.split("|")[0]!) || (typeof about === "object" && about !== null && (gone.has(about.plant ?? "") || gone.has(about.item ?? "")));
		if (mine) erased++;
		else h[key] = value;
	}
	return { facts: f, hand: h, names: [...names], erased };
}

/** What an invented example leaves behind: the name, who keeps it, and every word that is about nothing invented. */
export function cleared(facts: Records, hand: Records): { readonly facts: Records; readonly hand: Records } {
	const { sample: _sample, ...meta } = (facts.meta ?? {}) as { sample?: true };
	const plant = (key: string) => (hand[key] as { plant?: string | null } | undefined)?.plant;
	const own = (key: string) => key === "settings" || key === "draft:whole" || key.startsWith("sent:") || ((key.startsWith("note:") || key === "draft:note") && plant(key) == null);
	return { facts: { meta }, hand: Object.fromEntries(Object.entries(hand).filter(([key]) => own(key) || (key.startsWith("taken:") && Object.hasOwn(hand, `note:${key.slice(6)}`) && own(`note:${key.slice(6)}`)))) };
}

const split = (key: string): [string, string] => [key.slice(0, Math.max(0, key.indexOf(":"))), key.slice(key.indexOf(":") + 1)];

/** Where what is left still says one of `names`: for the agent to look at, one by one. */
export function mentions(facts: Records, hand: Records, names: readonly string[]): string[] {
	return Object.entries({ ...facts, ...Object.fromEntries(Object.entries(hand).map(([key, value]) => [`the person's ${key}`, value])) })
		.filter(([, value]) => { const text = JSON.stringify(value) ?? ""; return names.some((name) => text.includes(JSON.stringify(name).slice(1, -1))); }).map(([key]) => key);
}
