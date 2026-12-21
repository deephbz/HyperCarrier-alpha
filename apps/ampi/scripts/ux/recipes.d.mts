// Types of recipes.mjs (the exploration capture inventory). Authority: the .mjs beside this file.

/** One scene. `route` is the hash route with the `read` place linked in; `setup` names a setup.mjs STEPS key. */
export type Recipe = {
	id: string;
	title: string;
	family: string;
	route: string;
	read?: string;
	setup?: string;
	theme?: string;
	target?: string;
	variant?: string;
	live?: boolean;
	/** The owner request the scene serves: its date and words. */
	serves?: { date: string; words: string };
	[option: string]: unknown;
};
export function thread(name?: string, panel?: string): string;
export const timeline: "#/v/timeline";
export const arc: string;
export const recipes: Recipe[];
