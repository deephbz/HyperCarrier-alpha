// A garden's history: a git repository of its own with one straight line of commits. garden.jsx is the garden, garden.md
// the same for people without Pi Roam. What Pi Roam knows of a commit (whose turn) is one trailer, so the files read
// without it.
import { execFile } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import type { Change, Garden } from "./model.ts";
import { markdown } from "./markdown.ts";
import type { Kept } from "./tend.ts";

const exec = promisify(execFile);
export const CODE = "garden.jsx";
/** Facts the code reads as `data`, kept beside it. */
export const DATA = "data.json";
const TRAILER = "Garden";

/** The turn of the conversation a commit came from. */
export type Turn = { readonly session: string; readonly conversation: string; readonly entry: number };
export type Note = {
	readonly by: "gardener" | "person";
	readonly turn?: Turn;
	readonly changed: readonly Change[];
	readonly kept: readonly Kept[];
	/** Parts whose words of the person's were changed, and why. */
	readonly overrode?: readonly { readonly part: string; readonly why: string }[];
	/** The person's notes it takes up. */
	readonly resolves?: readonly string[];
};
export type Commit = Note & { readonly sha: string; readonly at: number; readonly message: string };

const git = async (dir: string, args: string[], env: Record<string, string> = {}) =>
	(
		await exec("git", ["-C", dir, ...args], {
			maxBuffer: 16 * 1024 * 1024,
			env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: dir, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0", ...env },
		})
	).stdout;

export async function create(dir: string): Promise<void> {
	await mkdir(dir, { recursive: true, mode: 0o700 });
	await git(dir, ["init", "-q", "-b", "main"]);
}

/** Keeps `source` as the next commit. */
export async function commit(dir: string, source: string, garden: Garden, message: string, author: string, note: Note, page?: (garden: Garden, log: readonly Commit[]) => string): Promise<Commit> {
	await writeFile(join(dir, CODE), source, { mode: 0o600 });
	await writeFile(join(dir, "garden.md"), markdown(garden), { mode: 0o600 });
	await git(dir, ["add", "-A", "--", ".", ":!page.html"]);
	const name = author.replace(/[<>\n]/g, "").trim() || "someone";
	const who = { GIT_AUTHOR_NAME: name, GIT_AUTHOR_EMAIL: `${note.by}@garden.invalid`, GIT_COMMITTER_NAME: name, GIT_COMMITTER_EMAIL: `${note.by}@garden.invalid` };
	await git(dir, ["commit", "-q", "--allow-empty", "-m", message, "-m", `${TRAILER}: ${JSON.stringify(note)}`], who);
	const all = await log(dir, 200);
	// Drawn after the commit it names; never part of the history.
	if (page !== undefined) await writeFile(join(dir, "page.html"), page(garden, all), { mode: 0o600 });
	return all[0]!;
}

/** The newest commits, newest first. */
export async function log(dir: string, count: number): Promise<Commit[]> {
	const out = await git(dir, ["log", `-${count}`, "--format=%H%x1f%ct%x1f%B%x1e"]);
	return out
		.split("\x1e")
		.map((row) => row.trim())
		.filter(Boolean)
		.map((row) => {
			const [sha, at, body] = row.split("\x1f") as [string, string, string];
			const cut = body.lastIndexOf(`\n${TRAILER}: `);
			const note = JSON.parse(body.slice(cut + TRAILER.length + 3)) as Note;
			return { sha, at: Number(at) * 1000, message: body.slice(0, cut).trim(), ...note };
		});
}

export const sourceNow = (dir: string) => readFile(join(dir, CODE), "utf8");
/** A file of a version, or null where it had none. */
export const fileAt = (dir: string, sha: string, file: string) => git(dir, ["show", `${sha}:${file}`]).catch(() => null);
export const sourceAt = (dir: string, sha: string) => git(dir, ["show", `${sha}:${CODE}`]);
/** What the code reads as `data`, at `sha` or now. */
export const dataAt = async (dir: string, sha = "HEAD"): Promise<unknown> => {
	const text = await fileAt(dir, sha, DATA);
	return text === null ? undefined : (JSON.parse(text) as unknown);
};
/** Keeps `data` with the next commit. */
export const writeData = (dir: string, data: unknown) => writeFile(join(dir, DATA), `${JSON.stringify(data, null, "\t")}\n`, { mode: 0o600 });
/** Puts the files back to the last commit, after a stop between writing and committing. */
export const restore = (dir: string) => git(dir, ["reset", "-q", "--hard", "HEAD"]);
