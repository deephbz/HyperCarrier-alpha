// One change under way: a map of flat keys with what the change sets and takes away laid over it. Nothing of the map
// itself is touched, so a refused change leaves no trace, and a kept one is only its few keys.
export type Records = Readonly<Record<string, unknown>>;
export type Patch = ReadonlyMap<string, unknown>;

const same = (a: unknown, b: unknown): boolean => {
	if (Object.is(a, b)) return true;
	if (typeof a !== "object" || typeof b !== "object" || a === null || b === null || Array.isArray(a) !== Array.isArray(b)) return false;
	const [x, y] = [a as Record<string, unknown>, b as Record<string, unknown>];
	const keys = Object.keys(x);
	return keys.length === Object.keys(y).length && keys.every((key) => Object.hasOwn(y, key) && same(x[key], y[key]));
};
export { same };

export class Step {
	readonly #base: Records;
	/** `undefined`: taken away. */
	readonly #set = new Map<string, unknown>();
	constructor(base: Records) {
		this.#base = base;
	}
	get<T>(key: string): T | undefined {
		return (this.#set.has(key) ? this.#set.get(key) : Object.hasOwn(this.#base, key) ? this.#base[key] : undefined) as T | undefined;
	}
	has(key: string): boolean {
		return this.get(key) !== undefined;
	}
	/** Keeps `value`, or takes the key away with `undefined`. Nothing changes when it says so already. */
	set(key: string, value: unknown): void {
		const before = Object.hasOwn(this.#base, key) ? this.#base[key] : undefined;
		if (same(before, value)) this.#set.delete(key);
		else this.#set.set(key, value);
	}
	/** Every record `<kind>:<id>` as it stands, by its id. */
	of<T>(kind: string): [string, T][] {
		const head = `${kind}:`;
		const keys = new Set([...Object.keys(this.#base), ...this.#set.keys()]);
		return [...keys].filter((key) => key.startsWith(head)).flatMap((key) => {
			const value = this.get<T>(key);
			return value === undefined ? [] : [[key.slice(head.length), value] as [string, T]];
		});
	}
	get patch(): Patch {
		return this.#set;
	}
	/** The whole map as the change leaves it. */
	whole(): Record<string, unknown> {
		const all = { ...this.#base };
		for (const [key, value] of this.#set) if (value === undefined) delete all[key]; else all[key] = value;
		return all;
	}
}

/** What is wrong with a change, all of it, in words for who made it. */
export class Refused extends Error {
	readonly problems: readonly string[];
	constructor(problems: readonly string[]) {
		super(problems.slice(0, 20).join("\n") + (problems.length > 20 ? `\nand ${problems.length - 20} more` : ""));
		this.problems = problems;
	}
}
