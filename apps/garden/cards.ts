// One small file per garden beside the repositories: what the page over every garden shows, without opening any.
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { GardenCard } from "./contract.ts";

const FOLDER = ".cards";
/** Who shows the cards now. Every card is written by this server, so telling them here misses none. */
const watching = new Set<() => void>();
const changed = () => {
	for (const tell of watching) tell();
};

export async function writeCard(root: string, card: GardenCard): Promise<void> {
	const dir = join(root, FOLDER);
	await mkdir(dir, { recursive: true, mode: 0o700 });
	const file = join(dir, `${card.garden}.json`);
	await writeFile(`${file}.tmp`, JSON.stringify(card), { mode: 0o600 });
	await rename(`${file}.tmp`, file);
	changed();
}

export async function dropCard(root: string, garden: string): Promise<void> {
	await rm(join(root, FOLDER, `${garden}.json`), { force: true });
	changed();
}

export async function readCards(root: string): Promise<GardenCard[]> {
	const files = await readdir(join(root, FOLDER)).catch(() => []);
	const cards = await Promise.all(files.filter((name) => name.endsWith(".json")).map(async (name) => {
		// Gone between the two reads: a garden just removed.
		const text = await readFile(join(root, FOLDER, name), "utf8").catch(() => null);
		return text === null ? [] : [JSON.parse(text) as GardenCard];
	}));
	return cards.flat().sort((a, b) => b.asks.length - a.asks.length || b.at - a.at);
}

/** The cards now, and `next` with them after each change, in order; `stop` ends it. */
export async function watchCards(root: string, next: (cards: GardenCard[]) => void): Promise<{ now: GardenCard[]; stop: () => void }> {
	let last = Promise.resolve();
	let stopped = false;
	let begin = () => {};
	const begun = new Promise<void>((resolve) => (begin = resolve));
	const tell = () => {
		last = last.then(() => begun).then(async () => {
			const cards = await readCards(root);
			if (!stopped) next(cards);
		}).catch(() => {});
	};
	// Heard from before the first read, told after it: a change in between is neither lost nor early.
	watching.add(tell);
	const stop = () => {
		stopped = true;
		watching.delete(tell);
	};
	try {
		return { now: await readCards(root), stop };
	} catch (error) {
		stop();
		throw error;
	} finally {
		setTimeout(begin, 0);
	}
}
