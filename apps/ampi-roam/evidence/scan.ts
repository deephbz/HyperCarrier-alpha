// SessionSearch has no conversation constraint; SearchHistory is worker-only. Scan on the worker through
// the existing Read grant. Keep only a cursor and small excerpts, never a history cache.
import type { EntriesPage, EntriesQuery } from "@earendil-works/pi-roam/v1/sessions";
import type { EntryRecord } from "@earendil-works/pi-roam/v1/web";
import { project, type EvidenceSource, type EvidenceTarget } from "./projection.ts";

export type ReadPage = (query: EntriesQuery, signal: AbortSignal) => Promise<EntriesPage>;
export type Hit = { source: EvidenceSource; label: string; excerpt: string };
type Entry = EntryRecord["id"];
export type Position = {
	through: Entry;
	// The last examined entry, excluded on resume. The API takes inclusive IDs, not page offsets.
	before?: Entry;
	scanned: number;
	hits: Hit[];
};
export const limits = { pages: 20, bytes: 8 * 1024 * 1024, hits: 20, pageSize: 100 } as const;
export type Stop = "start" | "pages" | "bytes" | "hits" | "cancelled" | "failed";

/** One user-initiated pass. The byte threshold stops the NEXT read, since entries has no wire size option. */
export async function scan(
	target: EvidenceTarget,
	query: string,
	initial: Position,
	read: ReadPage,
	signal: AbortSignal,
	progress: (position: Position) => void,
): Promise<Stop> {
	const term = query.trim().toLowerCase();
	if (!term) return "cancelled";
	let cursor = initial;
	let bytes = 0;
	const encoder = new TextEncoder();
	for (let pageNo = 0; pageNo < limits.pages; pageNo++) {
		if (signal.aborted) return "cancelled";
		const anchor = cursor.before ?? cursor.through;
		const page = await read({ maxEntry: anchor, limit: limits.pageSize, order: "descending" }, signal);
		if (signal.aborted) return "cancelled";
		const entries = page.items as EntryRecord[];
		// AgentConversation returns oldest first even on a descending query. Never skip an unseen gap.
		if (entries.length > limits.pageSize || entries.at(-1)?.id !== anchor) return "failed";
		const start = entries.length - (cursor.before === undefined ? 1 : 2);
		if (start < 0) return page.more ? "failed" : "start";
		const hits = cursor.hits.slice();
		bytes += encoder.encode(JSON.stringify(page)).byteLength;
		for (let i = start; i >= 0; i--) {
			const entry = entries[i]!;
			if (i + 1 < entries.length && entry.id >= entries[i + 1]!.id) return "failed";
			const row = project(target, entry);
			const at = row.prose.toLowerCase().indexOf(term);
			if (at >= 0) {
				const left = Math.max(0, at - 60),
					right = at + term.length + 90;
				hits.push({
					source: row.source,
					label: row.label,
					excerpt: `${left ? "…" : ""}${row.prose.slice(left, right)}${right < row.prose.length ? "…" : ""}`,
				});
			}
			cursor = { through: initial.through, before: entry.id, scanned: cursor.scanned + 1, hits };
			if (hits.length >= limits.hits) {
				progress(cursor);
				return i === 0 && !page.more ? "start" : "hits";
			}
		}
		progress(cursor);
		if (!page.more) return "start";
		if (bytes >= limits.bytes) return "bytes";
	}
	return "pages";
}
