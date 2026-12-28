// The history of a Grounds: a git repository of its own, one straight line, one commit per change. `grounds.json` is
// what agents wrote, `hand.json` what the person did, `grounds.md` the same to read. The live state is the store's;
// the repository follows it. A commit that could not be made is made good by the next one: it holds the whole state.
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { GONE, without } from "./forget.ts";
import { markdown } from "./page.ts";
import type { Records } from "./step.ts";

const exec = promisify(execFile);
const TRAILER = "Grounds";
/** What a commit was: `rev` of the change (0: the person's hand alone), and the keys of the facts it touched. */
export type Note = { readonly rev: number; readonly by: "agent" | "person"; readonly keys: readonly string[]; readonly session?: string };
export type Commit = Note & { readonly sha: string; readonly at: number; readonly message: string };

/** `rev` stands first: `before` finds a commit by it. */
const noted = ({ rev, by, keys, session }: Note) => JSON.stringify({ rev, by, keys, session });

/** Never the repository of a folder above: a home that is one would get the person's life in its history. */
const ENV = (dir: string) => ({ GIT_CEILING_DIRECTORIES: dirname(dir), PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: dir, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0" });
const git = async (dir: string, args: string[], env: Record<string, string> = {}) => (await exec("git", ["-C", dir, ...args], { maxBuffer: 256 * 1024 * 1024, env: { ...ENV(dir), ...env } })).stdout;
const there = (path: string) => stat(path).then(() => true, (error: NodeJS.ErrnoException) => {
	if (error.code === "ENOENT") return false;
	throw error;
});

/** Words begun and not sent, and what was seen, are no history. */
const lasting = (hand: Records): Records => Object.fromEntries(Object.entries(hand).filter(([key]) => !/^(draft|ans|seen):/.test(key)));
const text = (records: Records) => `${JSON.stringify(Object.fromEntries(Object.entries(records).sort(([a], [b]) => (a < b ? -1 : 1))), null, "\t")}\n`;
const files = (facts: Records, hand: Records): Record<string, string> => ({ "grounds.json": text(facts), "hand.json": text(lasting(hand)), "grounds.md": markdown(facts, hand) });

/** Finishes an erasing that a stop cut in two, and makes the repository when there is none. */
async function ready(dir: string): Promise<void> {
	// One that a stop left half made holds nothing.
	if (!(await there(join(dir, ".git", "HEAD")))) await rm(join(dir, ".git"), { recursive: true, force: true });
	if (!(await there(join(dir, ".git")))) {
		if (await there(join(`${dir}.new`, ".whole"))) {
			await rm(dir, { recursive: true, force: true });
			await rename(`${dir}.new`, dir);
			await rm(join(dir, ".whole"));
		} else {
			await mkdir(dir, { recursive: true, mode: 0o700 });
			await git(dir, ["init", "-q", "-b", "main"]);
		}
	}
	await rm(`${dir}.new`, { recursive: true, force: true });
	await rm(`${dir}.old`, { recursive: true, force: true });
}

/** Keeps the state as the next commit. Nothing is written when nothing differs, except for a change of the facts. */
export async function commit(dir: string, facts: Records, hand: Records, message: string, author: string, note: Note): Promise<void> {
	await ready(dir);
	for (const [name, content] of Object.entries(files(facts, hand))) await writeFile(join(dir, name), content, { mode: 0o600 });
	// Nobody else writes here: what a stop left locked or cut in two is made anew.
	for (const left of ["index.lock", "index", "HEAD.lock", "refs/heads/main.lock", "config.lock", "packed-refs.lock"]) await rm(join(dir, ".git", left), { force: true });
	await git(dir, ["add", "-A"]);
	if (note.rev === 0 && (await git(dir, ["status", "--porcelain"])) === "") return;
	const plain = (text: string) => text.replace(/[\x00-\x20\x7f]+/g, " ").trim();
	const name = plain(author).replace(/[<>]/g, "").trim() || "someone", mail = `${note.by}@grounds.invalid`;
	await git(dir, ["commit", "-q", "--allow-empty", "-m", plain(message).slice(0, 300) || "A change", "-m", `${TRAILER}: ${noted(note)}`], { GIT_AUTHOR_NAME: name, GIT_AUTHOR_EMAIL: mail, GIT_COMMITTER_NAME: name, GIT_COMMITTER_EMAIL: mail });
}

type Raw = Commit & { readonly author: string; readonly mail: string; readonly zone: string };
async function log(dir: string, args: readonly string[]): Promise<Raw[]> {
	if (!(await there(join(dir, ".git")))) return [];
	const out = await git(dir, ["log", "--format=%H%x1f%ct%x1f%an%x1f%ae%x1f%ad%x1f%B%x1e", "--date=format:%z", ...args]).catch((error: { stderr?: string }) => {
		if (error.stderr?.includes("does not have any commits yet")) return "";
		throw error;
	});
	return out.split("\x1e").map((row) => row.trim()).filter(Boolean).map((row) => {
		const [sha, at, author, mail, zone, body] = row.split("\x1f") as [string, string, string, string, string, string];
		const cut = body.lastIndexOf(`\n${TRAILER}: `);
		return { sha, at: Number(at) * 1000, author, mail, zone, message: body.slice(0, cut).trim(), ...(JSON.parse(body.slice(cut + TRAILER.length + 3)) as Note) };
	});
}

const at = async (dir: string, sha: string, file: string) => JSON.parse(await git(dir, ["show", `${sha}:${file}`])) as Records;

/** The keys change `rev` touched, and the facts just before it; `undefined` when the history does not hold it. */
export async function before(dir: string, rev: number): Promise<{ readonly keys: readonly string[]; readonly facts: Records } | undefined> {
	const [found] = await log(dir, ["-1", "--fixed-strings", `--grep=${TRAILER}: {"rev":${rev},`]);
	if (found === undefined || found.rev !== rev) return undefined;
	const [, earlier] = await log(dir, ["-2", found.sha]);
	const facts = earlier === undefined ? {} : await at(dir, earlier.sha, "grounds.json");
	const { rev: last = 0, sample } = (facts.meta ?? {}) as { rev?: number; sample?: true };
	// A change between them is missing here: taking this one back would silently take that one back too.
	if (last !== rev - 1) return undefined;
	// Before the first real change stood an invented example, or nothing: nothing of it comes back.
	return { keys: found.keys, facts: sample ? {} : facts };
}

/** Every value `pick` found, each time it changed, oldest first. */
export async function each<T>(dir: string, key: string, pick: (facts: Records) => T): Promise<{ readonly at: number; readonly message: string; readonly value: T }[]> {
	const commits = (await log(dir, ["--reverse"])).filter((one) => one.keys.includes(key));
	const read = reader(dir);
	try {
		const out = [];
		for (const one of commits) out.push({ at: one.at, message: one.message, value: pick(JSON.parse(await read.file(`${one.sha}:grounds.json`)) as Records) });
		return out;
	} finally {
		read.end();
	}
}

/** One `git cat-file` for many files: a process each would take minutes over a long history. */
function reader(dir: string) {
	const child = spawn("git", ["-C", dir, "cat-file", "--batch"], { env: ENV(dir) });
	child.stdin.on("error", () => {});
	const chunks = child.stdout[Symbol.asyncIterator]() as AsyncIterator<Buffer>;
	let held = Buffer.alloc(0);
	const more = async () => {
		const { value, done } = await chunks.next();
		if (done) throw new Error("grounds: git stopped reading the history");
		held = Buffer.concat([held, value]);
	};
	return {
		file: async (name: string): Promise<string> => {
			child.stdin.write(`${name}\n`);
			let end: number;
			while ((end = held.indexOf(10)) < 0) await more();
			const head = held.subarray(0, end).toString();
			held = held.subarray(end + 1);
			const size = Number(/ blob (\d+)$/.exec(head)?.[1] ?? Number.NaN);
			if (Number.isNaN(size)) throw new Error(`grounds: the history has no ${name}`);
			const parts: Buffer[] = [];
			let have = held.length;
			while (have < size + 1) {
				const { value, done } = await chunks.next();
				if (done) throw new Error("grounds: git stopped reading the history");
				parts.push(value);
				have += value.length;
			}
			const all = parts.length === 0 ? held : Buffer.concat([held, ...parts]);
			held = all.subarray(size + 1);
			return all.subarray(0, size).toString("utf8");
		},
		end: () => child.stdin.end(),
	};
}

/** Writes the whole history again without `ids`, and swaps the repositories. Safe to repeat after a stop. */
export async function erase(dir: string, ids: readonly string[]): Promise<void> {
	await ready(dir);
	const commits = await log(dir, ["--reverse"]);
	if (commits.length === 0) return;
	const fresh = `${dir}.new`;
	await mkdir(fresh, { recursive: true, mode: 0o700 });
	await git(fresh, ["init", "-q", "-b", "main"]);
	const child = spawn("git", ["-C", fresh, "fast-import", "--quiet", "--date-format=raw"], { env: ENV(fresh) });
	let said = "";
	child.stderr.on("data", (chunk: Buffer) => (said += chunk.toString()));
	child.stdin.on("error", () => {});
	const closed = once(child, "close") as Promise<[number]>;
	const over = closed.then(() => Promise.reject(new Error("grounds: git stopped writing the history")));
	over.catch(() => {});
	const feed = async (content: string) => void (child.stdin.write(content) || (await Promise.race([once(child.stdin, "drain"), over])));
	const read = reader(dir);
	const data = (content: string) => `data ${Buffer.byteLength(content)}\n${content}\n`;
	try {
		for (const one of commits) {
			const had = { facts: JSON.parse(await read.file(`${one.sha}:grounds.json`)) as Records, hand: JSON.parse(await read.file(`${one.sha}:hand.json`)) as Records };
			const left = without(had.facts, had.hand, ids);
			const about = (key: string) => ids.some((id) => key === id || key.endsWith(`:${id}`)) || (Object.hasOwn(had.facts, key) && !Object.hasOwn(left.facts, key));
			const named = one.keys.some(about) || left.names.some((name) => one.message.includes(name));
			const note: Note = { rev: one.rev, by: one.by, keys: one.keys.filter((key) => !about(key)), ...(one.session === undefined ? {} : { session: one.session }) };
			const who = `${one.author} <${one.mail}> ${Math.floor(one.at / 1000)} ${one.zone}`;
			await feed(`commit refs/heads/main\nauthor ${who}\ncommitter ${who}\n${data(`${named ? GONE : one.message}\n\n${TRAILER}: ${noted(note)}\n`)}deleteall\n`);
			for (const [name, content] of Object.entries(files(left.facts, left.hand))) await feed(`M 100644 inline ${name}\n${data(content)}`);
		}
		child.stdin.end("done\n");
		const [code] = await closed;
		if (code !== 0) throw new Error(`grounds: the history could not be written again: ${said.slice(-400)}`);
		await git(fresh, ["reset", "-q", "--hard", "main"]);
		await writeFile(join(fresh, ".whole"), "");
	} catch (error) {
		child.kill();
		await rm(fresh, { recursive: true, force: true });
		throw error;
	} finally {
		read.end();
	}
	await rename(dir, `${dir}.old`);
	await rename(fresh, dir);
	await rm(join(dir, ".whole"));
	await rm(`${dir}.old`, { recursive: true, force: true });
}

export const readState = async (dir: string): Promise<{ facts: Records; hand: Records }> => ({ facts: JSON.parse(await readFile(join(dir, "grounds.json"), "utf8")) as Records, hand: JSON.parse(await readFile(join(dir, "hand.json"), "utf8")) as Records });
