// One bounded pass on the selected conversation. Neither prior hits nor counts cross back into the worker.
import {
	arr,
	int,
	lit,
	method,
	obj,
	oneOf,
	opt,
	Session,
	SessionId,
	type Static,
	str,
	union,
} from "@earendil-works/pi-roam/v1";
import { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { EntriesPage } from "@earendil-works/pi-roam/v1/sessions";
import { ampiPlugin } from "../plugin.ts";
import type { EvidenceSource } from "./projection.ts";
import { limits } from "./scan.ts";

const target = { session: SessionId, conversation: ConversationKey };
const positive = { min: 1, max: Number.MAX_SAFE_INTEGER };
const entry = int<EvidenceSource["entry"]>(positive);
const source = obj({ ...target, entry, origin: int<EvidenceSource["origin"]>(positive) });
const hit = obj({ source, label: str({ max: 1024 }), excerpt: str({ max: 640 }) });
export const FindQuery = obj({ query: str({ min: 1, max: 160 }), through: entry, before: opt(entry) });
export type FindQuery = Static<typeof FindQuery>;
export const FindResult = obj({
	scanned: int({ min: 0, max: limits.pages * limits.pageSize }),
	before: opt(entry),
	hits: arr(hit, { max: limits.hits }),
	stop: oneOf("start", "pages", "bytes", "hits", "failed"),
});
export type FindResult = Static<typeof FindResult>;
export const FindHistory = ampiPlugin.remote("find-history", {
	version: 1,
	params: target,
	hostAddress: ({ session }) => Session({ session }),
	admission: obj({}),
	methods: { find: method(FindQuery, FindResult) },
	ticks: { read: { gives: ["find"] } },
});

/**
 * Rarebit's Prev/Next past the loaded page: the nearest owner message (`ownerInput`) before (`older`) or after (`newer`)
 * entry `from`, exclusive, in the selected conversation, scanned on the worker through the same Read as Find. One call
 * reads at most `seekLimits.pages` pages of `seekLimits.pageSize` entries (2,000) and stops at `seekLimits.bytes`.
 */
export const seekLimits = { pages: 20, pageSize: 100, bytes: 8 * 1024 * 1024 } as const;
/** `max`: the entries this call may examine (left out: the whole bound), so a press can share a budget with the page. */
export const SeekQuery = obj({
	direction: oneOf("older", "newer"),
	from: entry,
	max: opt(int({ min: 1, max: seekLimits.pages * seekLimits.pageSize })),
});
export type SeekQuery = Static<typeof SeekQuery>;
const scanned = int({ min: 0, max: seekLimits.pages * seekLimits.pageSize });
/**
 * `found`: the owner message's entry, the read page holding it and that read's anchor. `none`: the history's start (older) or its newest committed entry (newer)
 * without one. `more`: the bound reached without one; continue with `from` (the last entry examined, exclusive).
 * `failed`: a bad query, a lost Read, a cancelled call or a page that skipped entries; nothing is claimed.
 */
export const SeekResult = union([
	// With the native page it was found in and that page's anchor (`historical(target, page, direction, anchor)`), so
	// the page can show it without another read.
	obj({ kind: lit("found"), entry, scanned, anchor: entry, page: EntriesPage }),
	obj({ kind: lit("none"), scanned }),
	obj({ kind: lit("more"), from: entry, scanned }),
	obj({ kind: lit("failed") }),
]);
export type SeekResult = Static<typeof SeekResult>;
export const OwnerSeek = ampiPlugin.remote("owner-seek", {
	version: 1,
	params: target,
	hostAddress: ({ session }) => Session({ session }),
	admission: obj({}),
	methods: { seek: method(SeekQuery, SeekResult) },
	ticks: { read: { gives: ["seek"] } },
});
