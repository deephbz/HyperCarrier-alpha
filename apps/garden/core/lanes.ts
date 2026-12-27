// The graph beside the text, as `jj log` draws one: a dot per row in reading order, and a lane for each part that others
// wait for, from it to the last of them. Rows keep the outline's order, so a part is found at the same place in both.
import type { Placed } from "./model.ts";

export type Link = { readonly from: string; readonly to: string; readonly kind: "needs" | "option" | "picked" };
export type Lanes = { readonly width: number; readonly lane: ReadonlyMap<string, number>; readonly links: readonly Link[] };

export function lanes(rows: readonly Placed[]): Lanes {
	const row = new Map(rows.map(({ part }, i) => [part.id, i]));
	const links: Link[] = [];
	for (const { part, parent } of rows) {
		for (const need of part.needs) if (row.has(need)) links.push({ from: need, to: part.id, kind: "needs" });
		const over = parent === null ? undefined : rows[row.get(parent) ?? -1]?.part;
		if (over?.kind === "choice") links.push({ from: over.id, to: part.id, kind: over.pick === part.id ? "picked" : "option" });
	}
	/** The rows a part's lane runs through: its own to the furthest it leads to. */
	const reach = (id: string): [number, number] => {
		const own = row.get(id)!;
		const ends = links.filter((link) => link.from === id).map((link) => row.get(link.to)!);
		return [Math.min(own, ...ends), Math.max(own, ...ends)];
	};
	const lane = new Map<string, number>();
	const taken: [number, number][][] = [];
	for (const { part } of rows) {
		const [from, to] = reach(part.id);
		// A lane that ends in this row goes on through it: the first thing it waits for is straight above.
		const free = (at: number) => (taken[at] ?? []).every(([a, b]) => b <= from || a >= Math.max(to, from + 1));
		const before = links.filter((link) => link.to === part.id).map((link) => lane.get(link.from)).filter((at) => at !== undefined);
		let at = before.sort((a, b) => a - b).find((one) => free(one)) ?? 0;
		while (!free(at)) at++;
		lane.set(part.id, at);
		taken[at] = [...(taken[at] ?? []), [from, Math.max(to, from + 1)]];
	}
	return { width: Math.max(0, ...lane.values()) + 1, lane, links };
}
