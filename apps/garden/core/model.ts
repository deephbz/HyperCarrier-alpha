// What a garden is once its code has run: a tree of parts and text, plain data. Everything that shows, checks, compares
// or summarises a garden reads this, never the code. No Pi here: the same files serve the command line.

export const STATES = ["idea", "todo", "doing", "waiting", "done", "dropped"] as const;
export type State = (typeof STATES)[number];
export const STANDINGS = ["assumed", "supported", "insight", "overturned"] as const;
export type Standing = (typeof STANDINGS)[number];

/** Where a part or a text stands in the source, for a person's edits: `null` where the code computed it. */
export type At = { readonly start: number; readonly end: number; readonly line: number };

export type Text = { readonly kind: "text"; readonly text: string; readonly at: At | null };
export type Shape = { readonly tag: string; readonly attrs: Readonly<Record<string, string | number>>; readonly children: readonly (Shape | string)[] };
export type Figure = { readonly kind: "figure"; readonly title: string; readonly svg: Shape };
export type Option = { readonly name: string; /** What the button says, when the name is another language's. */ readonly label?: string; readonly gain?: string; readonly cost?: string };

type Common = {
	readonly id: string;
	readonly title: string;
	readonly body: readonly Block[];
	readonly at: At | null;
	/** Parts of this garden it comes after. */
	readonly needs: readonly string[];
	/** Who or what outside it waits for: a session, a person, or a day (YYYY-MM-DD), on which it comes to the front. */
	readonly waits: readonly string[];
	/** Where its evidence is. */
	readonly from: readonly string[];
	/** The day someone last held it against the facts. */
	readonly checked: string | null;
};
export type Node = Common & { readonly kind: "node"; readonly state: State | null };
export type Choice = Common & { readonly kind: "choice"; readonly pick: string | null };
export type Claim = Common & { readonly kind: "claim"; readonly standing: Standing };
export type Ask = Common & {
	readonly kind: "ask";
	readonly options: readonly Option[];
	readonly suggest: string | null;
	readonly by: string | null;
	readonly answer: string | null;
	/** The id it goes by where its answer is kept, when that is not here. */
	readonly ref: string | null;
};
export type Part = Node | Choice | Claim | Ask;
export type Block = Part | Text | Figure;
export type Garden = { readonly title: string; readonly now: string | null; readonly body: readonly Block[] };

export const isPart = (block: Block): block is Part => block.kind !== "text" && block.kind !== "figure";

/** A part where it stands: its number as people read it, its parent and depth. */
export type Placed = { readonly part: Part; readonly number: string; readonly parent: string | null; readonly depth: number };

/** Every part in the order it reads. */
export function placed(garden: Garden): Placed[] {
	const all: Placed[] = [];
	const walk = (body: readonly Block[], parent: string | null, prefix: string, depth: number) => {
		let n = 0;
		for (const block of body) {
			if (!isPart(block)) continue;
			const number = `${prefix}${++n}`;
			all.push({ part: block, number, parent, depth });
			walk(block.body, block.id, `${number}.`, depth + 1);
		}
	};
	walk(garden.body, null, "", 0);
	return all;
}

/** Many questions at once are a list to go through, not to read at a glance. */
const ASKS_OPEN = 3;

/**
 * Whether a part shows only its line at first. The top level and what holds other parts stand open, a detail waits
 * behind its line; what is done, dropped, overturned or not picked is folded, and so is a long group that only waits.
 */
export function folded({ part, depth }: Placed, parent: Part | undefined, asks: number): boolean {
	if (parent?.kind === "choice" && parent.pick !== null && parent.pick !== part.id) return true;
	if (part.kind === "node" && (part.state === "done" || part.state === "dropped")) return true;
	if (part.kind === "claim" && part.standing === "overturned") return true;
	if (depth === 0) return false;
	if (part.kind === "ask") return part.answer !== null || asks > ASKS_OPEN;
	if (part.kind === "choice") return false;
	return !part.body.some(isPart) || (part.kind === "node" && (part.state === "idea" || (part.state === "waiting" && part.body.length > 4)));
}

/** Whether what waits for this part may go on. */
export function settled(part: Part): boolean {
	if (part.kind === "node") return part.state === "done" || part.state === "dropped";
	if (part.kind === "choice") return part.pick !== null;
	if (part.kind === "ask") return part.answer !== null;
	return part.standing !== "assumed";
}

export type Touch = "new" | "changed" | "removed";
export type Change = { readonly id: string; readonly touch: Touch; readonly what: readonly string[] };

const ownText = (part: { readonly body: readonly Block[] }) =>
	part.body.filter((block) => !isPart(block)).map((block) => (block.kind === "text" ? block.text : JSON.stringify(block)));

/** What differs between two gardens, part by part: a part whose children alone changed is not named. */
export function changes(before: Garden | null, after: Garden): Change[] {
	const old = new Map((before === null ? [] : placed(before)).map((row) => [row.part.id, row]));
	const out: Change[] = [];
	for (const row of placed(after)) {
		const was = old.get(row.part.id);
		old.delete(row.part.id);
		if (was === undefined) {
			out.push({ id: row.part.id, touch: "new", what: [] });
			continue;
		}
		const what: string[] = [];
		const { body: a, at: _a, ...now } = row.part as Part & Record<string, unknown>;
		const { body: b, at: _b, ...then } = was.part as Part & Record<string, unknown>;
		for (const key of new Set([...Object.keys(now), ...Object.keys(then)]))
			if (JSON.stringify((now as Record<string, unknown>)[key]) !== JSON.stringify((then as Record<string, unknown>)[key])) what.push(key);
		if (JSON.stringify(ownText({ body: a })) !== JSON.stringify(ownText({ body: b }))) what.push("text");
		if (row.parent !== was.parent) what.push("place");
		if (what.length > 0) out.push({ id: row.part.id, touch: "changed", what });
	}
	for (const id of old.keys()) out.push({ id, touch: "removed", what: [] });
	return out;
}

/** The parts both gardens have that stand under another parent now, or changed places among their siblings. */
export function reordered(before: Garden, after: Garden): string[] {
	const byParent = (garden: Garden) => {
		const map = new Map<string | null, string[]>();
		for (const { part, parent } of placed(garden)) map.set(parent, [...(map.get(parent) ?? []), part.id]);
		return map;
	};
	const old = byParent(before);
	const parents = new Map(placed(before).map((row) => [row.part.id, row.parent]));
	const moved = placed(after).filter(({ part, parent }) => parents.has(part.id) && parents.get(part.id) !== parent).map(({ part }) => part.id);
	for (const [parent, now] of byParent(after)) {
		const then = old.get(parent) ?? [];
		const a = then.filter((id) => now.includes(id));
		const b = now.filter((id) => then.includes(id));
		if (a.join() !== b.join()) moved.push(...b.filter((id, i) => id !== a[i]));
	}
	return moved;
}

/** What a page over every garden needs of one: nothing else is read. */
export type Summary = {
	readonly title: string;
	readonly now: string | null;
	readonly asks: readonly { readonly id: string; readonly title: string; readonly by: string | null }[];
	readonly parts: number;
	readonly done: number;
};

export function summary(garden: Garden): Summary {
	const all = placed(garden).map(({ part }) => part);
	const nodes = all.filter((part) => part.kind === "node");
	return {
		title: garden.title,
		now: garden.now,
		asks: all.flatMap((part) => (part.kind === "ask" && part.answer === null ? [{ id: part.id, title: part.title, by: part.by }] : [])),
		parts: nodes.length,
		done: nodes.filter((part) => part.kind === "node" && part.state === "done").length,
	};
}
