// One change of a garden, checked whole before anything is kept: it runs, nothing is lost or moved by accident, and the
// person's own words and the part they are editing stay as they are.
import { type At, type Change, changes, type Garden, isPart, type Part, placed, reordered } from "./model.ts";
import { run } from "./run.ts";
import { GardenError, withAttribute, withText } from "./source.ts";

/** Words of the person's that stand in the garden: the agent changes them only with a reason. */
export type Kept = { readonly id: string; readonly what: "text" | "title" | "pick" | "answer"; readonly value: string };
export type Grown = { readonly source: string; readonly garden: Garden; readonly kept: readonly Kept[]; /** What the code reads as `data`. */ readonly data?: unknown };

export type Tending = {
	readonly edits?: readonly { readonly old: string; readonly new: string }[];
	/** The whole code, instead of edits. */
	readonly source?: string;
	/** What the code reads as `data` from now on; left out, it stays as it was. */
	readonly data?: unknown;
	/** Parts that go, named so that none goes unseen. */
	readonly removes?: readonly string[];
	/** Whether parts may change places. */
	readonly moves?: boolean;
	/** Why the person's words on a part are changed. */
	readonly overrides?: readonly { readonly part: string; readonly why: string }[];
};

const plain = (text: string) => text.replace(/\s+/g, " ").trim();

function applied(source: string, edits: NonNullable<Tending["edits"]>): string {
	let now = source;
	for (const [i, edit] of edits.entries()) {
		const found = now.split(edit.old).length - 1;
		if (edit.old === "" || found !== 1) throw new GardenError(`edit ${i + 1}: its old text is there ${edit.old === "" ? 0 : found} times, not once; read the garden and try again`);
		now = now.replace(edit.old, () => edit.new);
	}
	return now;
}

const stands = (garden: Garden, { id, what, value }: Kept): boolean => {
	const part = placed(garden).find((row) => row.part.id === id)?.part;
	if (part === undefined) return false;
	if (what === "text") return part.body.some((block) => block.kind === "text" && plain(block.text).includes(plain(value)));
	return (part as Part & Record<string, unknown>)[what] === value;
};

/** The agent's change. `busy`: the part the person is editing now. */
export async function tended(before: Grown | null, tending: Tending, busy: string | null = null): Promise<Grown & { changed: Change[]; overrode: string[] }> {
	if (tending.source !== undefined && tending.edits !== undefined) throw new GardenError("give either edits or source");
	if (tending.source === undefined && tending.edits === undefined && tending.data === undefined) throw new GardenError("give edits, source or new facts");
	const source = tending.source ?? applied(before?.source ?? "", tending.edits ?? []);
	const data = tending.data === undefined ? before?.data : tending.data;
	const garden = await run(source, data);
	const changed = changes(before?.garden ?? null, garden);
	const problems: string[] = [];
	// A part whose id the code never spelled out came from its data, and goes or moves with it.
	const spelled = (id: string) => before !== null && [`"${id}"`, `'${id}'`].some((one) => before.source.includes(one));
	const gone = changed.filter((one) => one.touch === "removed" && spelled(one.id) && !(tending.removes ?? []).includes(one.id)).map((one) => one.id);
	if (gone.length > 0) problems.push(`this drops ${gone.join(", ")}: keep them (state="done" or "dropped" folds a part), or name them in removes`);
	const moved = before === null || tending.moves === true ? [] : reordered(before.garden, garden).filter(spelled);
	if (moved.length > 0) problems.push(`this moves ${moved.join(", ")}: people find a part by its place; keep the order, or say moves: true`);
	if (busy !== null && changed.some((one) => one.id === busy)) problems.push(`the person is editing "${busy}" right now: leave it, and take it up when they are done`);
	const kept: Kept[] = [];
	const overrode: string[] = [];
	for (const one of before?.kept ?? []) {
		if (stands(garden, one)) kept.push(one);
		else if (tending.overrides?.some((over) => over.part === one.id)) overrode.push(one.id);
		else problems.push(`"${one.id}" holds the person's own ${one.what}: "${one.value.slice(0, 120)}". Keep it, or give the reason in overrides: [{ part: "${one.id}", why: "…" }]`);
	}
	if (problems.length > 0) throw new GardenError(problems.join("\n"));
	return { source, garden, kept, data, changed, overrode: [...new Set(overrode)] };
}

export type Touching =
	| { readonly id: string; readonly state: "todo" | "doing" | "done" }
	| { readonly id: string; readonly pick: string | null }
	| { readonly id: string; readonly answer: string }
	| { readonly id: string; readonly title: string }
	/** The part's `n`-th text; `was` is what the person saw. */
	| { readonly id: string; readonly n: number; readonly was: string; readonly text: string };

/** The person's change: exactly the place they touched. */
export async function touched(before: Grown, touching: Touching): Promise<Grown & { changed: Change[]; what: string }> {
	const part = placed(before.garden).find((row) => row.part.id === touching.id)?.part;
	if (part === undefined) throw new GardenError("that part is no longer there");
	const at = (place: At | null): At => {
		if (place === null) throw new GardenError("this is worked out by the garden's code: leave a note and the gardener changes it");
		return place;
	};
	let source: string;
	let own: Kept | null = null;
	let what: string;
	if ("text" in touching) {
		const texts = part.body.filter((block) => !isPart(block) && block.kind === "text");
		const text = texts[touching.n];
		if (text?.kind !== "text" || text.text !== touching.was) throw new GardenError("this text changed while you were writing");
		source = withText(before.source, at(text.at), touching.text);
		what = "text";
		if (touching.text.trim() !== "") own = { id: part.id, what: "text", value: touching.text.trim() };
	} else {
		const [name, value] = Object.entries(touching).find(([key]) => key !== "id") as ["state" | "pick" | "answer" | "title", string | null];
		if (name === "state" && part.kind !== "node") throw new GardenError("only a node has a state");
		source = withAttribute(before.source, at(part.at).start, name, value);
		what = name;
		if (name !== "state" && value !== null) own = { id: part.id, what: name, value };
	}
	const garden = await run(source, before.data);
	// What they changed again replaces what they had written there before.
	const kept = before.kept.filter((one) => one.id !== touching.id || stands(garden, one));
	return { source, garden, data: before.data, kept: own === null ? kept : [...kept.filter((one) => JSON.stringify(one) !== JSON.stringify(own)), own], changed: changes(before.garden, garden), what };
}
