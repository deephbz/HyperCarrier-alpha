// The `thread.outline` delta (P3): the Host's half (`outlineSince`) and the page's half (`applyOutline`) of one wire
// contract, in one home. Law: for any outline `O` and any outline `H` the page holds,
// `applyOutline(H, outlineSince(O, known(H), current))` equals `O` (test/outline-delta.property.test.ts).
import type { OutlineKnown, ThreadOutline, ThreadOutlineReply } from "./protocol.ts";

/** The outline window: the newest prompts a Host returns. */
export const OUTLINE_WINDOW = 2000;

/**
 * The outline a page needs, given what it holds. When `known` comes from the current derivation (`current`) and the
 * outline (its newest prompts) still holds the page's last prompt at the same ordinal, the reply carries only the
 * prompts after it, with `base` = the held version: an entry ID fixes its ancestry, so the prompts before it are the
 * page's. A compaction moves no ordinal, so it is a delta without prompts. Anything else gets the full outline without
 * `base`: a branch change or reindex that drops or moves that prompt, another derivation, or no or malformed `known`.
 */
export function outlineSince(outline: ThreadOutline, known: unknown, current: (version: string) => boolean): ThreadOutlineReply {
	const k = known as Partial<OutlineKnown> | undefined;
	if (typeof k?.version !== "string" || typeof k.lastId !== "string" || !Number.isInteger(k.lastOrdinal) || !current(k.version)) return outline;
	const { users } = outline;
	for (let i = users.length - 1; i >= 0; i--) {
		const user = users[i]!;
		if (user.ordinal < k.lastOrdinal!) break;
		if (user.id === k.lastId && user.ordinal === k.lastOrdinal) return { ...outline, users: users.slice(i + 1), base: k.version };
	}
	return outline;
}

/**
 * The page's half: a reply without `base` replaces the outline; a delta on the held version appends its prompts and
 * keeps the newest `OUTLINE_WINDOW`. A delta on any other base is unusable ("again": ask once without held state).
 */
export function applyOutline(held: ThreadOutline | undefined, reply: ThreadOutlineReply): ThreadOutline | "again" {
	const { base, ...outline } = reply;
	if (base === undefined) return outline;
	if (base !== held?.version) return "again";
	return { ...outline, users: [...held.users, ...outline.users].slice(-OUTLINE_WINDOW) };
}
