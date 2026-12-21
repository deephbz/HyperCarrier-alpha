// The outline-delta contract as the tests see it: the only place that names the proposed wire fields, so a rename in
// review changes this file alone (outline-task.md, "Proposed shape").
//
// FINAL contract (outline-task.md "## FINAL contract"):
// - A page that holds an outline tells the Host what it holds: `known` = { version, lastId, lastOrdinal }.
// - A Host on the same derivation whose current outline still contains that last prompt answers with the prompts after
//   it and `base` = the held version. A compaction moves no ordinal, so it is a zero-prompt delta.
// - A reply is a delta iff it carries `base`; without it, it is a full outline (old Host, reader reset, derivation bump).
// Both halves of the contract are product code: src/shared/outline-delta.ts.
import type { ThreadOutline } from "../src/shared/protocol.ts";

/** A `thread.outline` reply: today's full outline, or a delta on the held version. */
export type OutlineReply = ThreadOutline & { base?: string };

/** The request args of a page that holds `held`; without `held`, today's args (an old page). */
export function outlineArgs(threadId: string, held?: ThreadOutline): Record<string, unknown> {
	if (!held) return { threadId };
	const last = held.users.at(-1);
	return { threadId, known: { version: held.version, lastId: last?.id, lastOrdinal: last?.ordinal } };
}

/** The held state a request carries, or undefined for a request without it. */
export function heldOf(args: Record<string, unknown>): { version: string; lastId?: string; lastOrdinal?: number } | undefined {
	return args.known as never;
}

/** The base version a reply builds on, or undefined for a full outline. */
export const replyBase = (reply: OutlineReply): string | undefined => reply.base;

/** Bytes of a reply value on the wire (UTF-8 JSON); the frame envelope adds a fixed few bytes. */
export const replyBytes = (reply: unknown) => Buffer.byteLength(JSON.stringify(reply));
