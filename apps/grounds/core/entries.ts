// What an agent may put before the person, and what each kind must say. Every refusal names the entry and the part.
import type { Kind } from "../contract.ts";
import { known, longest, secret } from "./words.ts";

/** Required, then optional. Every kind also takes `item` and `checked`. */
const PARTS: Record<Kind, readonly [readonly string[], readonly string[]]> = {
	choose: [["suggest", "options", "hard", "soft", "brief"], ["by", "from", "stalls", "time"]],
	do: [["how", "late", "time"], ["by", "from", "stalls", "brief"]],
	decided: [["why", "undo"], []],
	done: [["before", "after", "how", "where"], ["waits", "risk"]],
	found: [["text", "source"], []],
};
const MOST: Record<string, number> = { title: 120, time: 60, suggest: 200, how: 2_000, brief: 20_000 };
const SHARED = ["id", "kind", "title", "item", "checked"];
export const isDay = (value: unknown): value is string => typeof value === "string" && /^\d{4}-\d\d-\d\d$/.test(value) && new Date(`${value}T12:00Z`).toISOString().startsWith(value);
export const isId = (value: unknown): value is string => typeof value === "string" && /^[a-z0-9][a-z0-9-]{0,63}$/.test(value);

/** What is wrong with entry `given`, or nothing. `items`: the plants there are. */
export function entryProblems(given: Record<string, unknown>, where: string, items: (id: string) => boolean): string[] {
	const bad: string[] = [];
	const parts = Object.hasOwn(PARTS, String(given.kind)) ? PARTS[given.kind as Kind] : undefined;
	if (parts === undefined) return [`${where}: kind is one of ${Object.keys(PARTS).join(", ")}`];
	const [required, optional] = parts;
	bad.push(...known(where, given, [...SHARED, ...required, ...optional]));
	if (!isId(given.id)) bad.push(`${where}: id is lower-case letters, digits and -, at most 64`);
	for (const part of ["title", ...required, ...optional, "checked"]) {
		if (part === "options" || part === "by" || part === "from") continue;
		if (given[part] === undefined ? required.includes(part) || part === "title" : true) bad.push(...sentence(`${where} ${part}`, given[part], MOST[part] ?? 600));
	}
	const about = [given.item ?? []].flat();
	for (const id of about) if (typeof id !== "string" || !items(id)) bad.push(`${where} item: there is no plant ${JSON.stringify(id)}`);
	for (const part of ["by", "from"]) if (given[part] !== undefined && !isDay(given[part])) bad.push(`${where} ${part}: a day like 2026-12-29, or leave it out`);
	if (given.kind === "choose" || given.kind === "do") {
		if (about.length === 0) bad.push(`${where} item: what waits for the person names the plant it is about`);
		if (isDay(given.by) && isDay(given.from) && given.from > given.by) bad.push(`${where} from: not after by`);
		if (given.from !== undefined && given.by === undefined && given.stalls === undefined) bad.push(`${where} from: only with by or stalls, else it never comes to the front`);
		if ((given.by !== undefined || given.stalls !== undefined) && given.time === undefined) bad.push(`${where} time: say how long it takes, like "5 minutes"`);
	}
	if (given.kind === "choose") {
		const { options } = given;
		if (!Array.isArray(options) || options.length < 2 || options.length > 4) bad.push(`${where} options: 2 to 4 of { name, gain, cost }`);
		else {
			for (const [n, option] of options.entries()) {
				const at = `${where} options[${n}]`;
				if (typeof option !== "object" || option === null) bad.push(`${at}: { name, gain, cost }`);
				else bad.push(...known(at, option, ["name", "gain", "cost"]), ...sentence(`${at} name`, option.name, 120), ...sentence(`${at} gain`, option.gain, 300), ...sentence(`${at} cost`, option.cost, 300));
			}
			const names = options.map((option) => option?.name);
			if (new Set(names).size !== names.length) bad.push(`${where} options: two have the same name`);
			if (typeof given.suggest === "string" && !names.some((name) => typeof name === "string" && name !== "" && (given.suggest as string).includes(name))) bad.push(`${where} suggest: holds the name of the option you suggest, word for word`);
		}
	}
	return bad;
}

/** A text that must say something, at most `most` characters. */
export function sentence(where: string, value: unknown, most: number): string[] {
	if (typeof value !== "string" || value.trim() === "") return [`${where}: say it in a sentence, not empty`];
	return [...longest(where, value, most), ...secret(where, value)];
}
