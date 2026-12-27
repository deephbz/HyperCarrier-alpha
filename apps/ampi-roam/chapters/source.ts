// Worker only. The committed fork supplies usage in entry order; only Rarebits supply model prose.
import type { Context, SessionId } from "@earendil-works/pi-roam/v1";
import { type ConversationKey, conversationKey } from "@earendil-works/pi-roam/v1/harness";
import type { Conversation, Cursor, EntryRecord } from "@earendil-works/pi-roam/v1/worker";
import { rarebit } from "../evidence/assessment.ts";
import { project } from "../evidence/projection.ts";
import { fingerprint } from "./construct.ts";
import type { ArcReceipt, Bullet, Claim, UsageSeries } from "./shared.ts";
import type { ArcSource } from "./types.ts";

export type Source = {
	source: ArcSource;
	through: number;
	origins: Record<string, string>;
	unpricedIds: Set<string>;
};

// Limit the retained projection, not the size of discarded tool results, metadata and images.
const MAX_ENTRIES = 200_000;
const MAX_PROSE_MIB = 64;
const PAGE_SIZE = 16;
const BUCKET_MS = 900_000;

// Same measured inputs as the board, including metered tools but not tool arguments or results.
function spend(entry: EntryRecord) {
	const message = entry.model?.[0];
	const assistant = entry.kind === "pi.assistant";
	const usage = assistant && message?.role === "assistant"
		? message.usage
		: entry.kind === "pi.tool-result" && message?.role === "toolResult" ? message.usage : undefined;
	if (!usage) return { tokens: 0, cost: 0, unknown: assistant };
	const counts = [usage.input, usage.output, usage.cacheRead, usage.cacheWrite];
	const tokens = counts.every((n) => Number.isSafeInteger(n) && n >= 0)
		? counts.reduce((a, b) => a + b, 0)
		: usage.totalTokens;
	const total = usage.cost?.total;
	const measured = Number.isSafeInteger(tokens) && tokens >= 0;
	const priced = Number.isFinite(total) && (total > 0 || (total === 0 && usage.cost.totalFromProvider));
	// An all-zero placeholder is not evidence of a free call. The pinned core requires numeric sums.
	return {
		tokens: measured ? tokens : 0,
		cost: priced ? total : 0,
		unknown: !measured || !priced,
	};
}

export async function loadSource(
	handle: Conversation,
	session: SessionId,
	conversation: ConversationKey,
	ctx: Context,
): Promise<Source> {
	if (conversationKey(handle.id) !== conversation) throw new Error("Arc conversation mismatch");
	const items: ArcSource["items"] = [];
	const entries: ArcSource["entries"] = [];
	const origins: Record<string, string> = {};
	const unpricedIds = new Set<string>();
	let cursor: Cursor | undefined;
	let proseBytes = 0;
	// Start at the newest committed entry. Later appends cannot slip into an older page.
	do {
		const page = await handle.entries({ order: "descending" }, PAGE_SIZE, cursor, ctx);
		for (const entry of page.items) {
			if (entries.length >= MAX_ENTRIES)
				throw Object.assign(new Error(`Arc history exceeds ${MAX_ENTRIES.toLocaleString("en-US")} entries`), { code: "history-too-large" });
			const row = project({ session, conversation }, entry);
			const id = String(entry.id);
			const t = row.time !== undefined && row.time > 0 ? new Date(row.time).toISOString() : null;
			const { tokens, cost, unknown } = spend(entry);
			entries.push({ id, at: t ?? "", tokens, cost });
			if (unknown) unpricedIds.add(id);
			if (!rarebit(row)) continue;
			proseBytes += Buffer.byteLength(row.prose);
			if (proseBytes > MAX_PROSE_MIB * 1024 * 1024)
				throw Object.assign(new Error(`Arc Rarebit prose exceeds ${MAX_PROSE_MIB} MiB of UTF-8 text`), { code: "history-too-large" });
			origins[id] = conversationKey(row.source.origin);
			items.push({
				id,
				kind: row.role === "user" ? "user" : row.outcome === "stop" ? "stop" : "continuation",
				owner: row.author === "person",
				t,
				// Detach a possible substring of a decoded JSON record without altering UTF-16 code units.
				text: Buffer.from(row.prose, "utf16le").toString("utf16le"),
			});
		}
		cursor = page.next;
	} while (cursor !== undefined);
	items.reverse();
	entries.reverse();
	return {
		source: { session: `${session}/${conversation}`, selector: "roam-rarebit-v1", fingerprint: fingerprint(items), items, entries },
		through: Number(entries.at(-1)?.id ?? 0),
		origins,
		unpricedIds,
	};
}

/** Publish only cited origins and the receipt's covered intervals, even when more windows remain. */
export function projectReceipt(
	input: Source,
	receipt: ArcReceipt,
): { origins: Record<string, string>; unpriced: number[]; series?: UsageSeries } {
	const { source, unpricedIds } = input;
	if (receipt.session !== source.session || receipt.selector !== source.selector ||
		source.items[receipt.asOfCount - 1]?.id !== receipt.asOf ||
		fingerprint(source.items.slice(0, receipt.asOfCount)) !== receipt.fingerprint)
		throw new Error("Arc receipt does not match this history");
	const origins: Record<string, string> = {};
	function cite(claim: Claim) {
		for (const { id } of claim.cites) {
			const origin = input.origins[id];
			if (typeof origin !== "string") throw new Error("Missing Arc citation origin");
			origins[id] = origin;
		}
	}
	function bullet(item: Bullet) {
		cite(item);
		item.children?.forEach(bullet);
	}
	cite(receipt.goal);
	cite(receipt.now);
	receipt.points.forEach(cite);

	const index = new Map(source.entries.map((entry, i) => [entry.id, i]));
	const unpriced: number[] = [];
	// Sparse occupied bins only. Even centuries apart, there cannot be more bins than entries.
	const bins = new Map<number, [number, number, number]>();
	let start = Infinity, end = -Infinity, measured = false;
	for (const chapter of receipt.chapters) {
		cite(chapter.summary.scope);
		chapter.summary.bullets.forEach(bullet);
		const first = index.get(chapter.firstId), last = index.get(chapter.lastId);
		if (first === undefined || last === undefined || first > last) throw new Error("Missing Arc chapter interval");
		let unknown = false;
		for (let i = first; i <= last; i++) {
			const entry = source.entries[i]!;
			unknown ||= unpricedIds.has(entry.id);
			const time = Date.parse(entry.at);
			if (!Number.isFinite(time)) continue;
			start = Math.min(start, time);
			end = Math.max(end, time);
			const key = Math.floor(time / BUCKET_MS) * BUCKET_MS;
			const bin = bins.get(key) ?? [key, 0, 0];
			bin[1] += entry.tokens;
			bin[2] += entry.cost;
			measured ||= entry.tokens > 0 || entry.cost > 0;
			bins.set(key, bin);
		}
		if (unknown || (chapter.tokens === 0 && chapter.cost === 0)) unpriced.push(chapter.n);
	}
	if (!bins.size) return { origins, unpriced };
	const buckets = [...bins.values()].sort((a, b) => a[0] - b[0]);
	return { origins, unpriced, series: { bucketMs: BUCKET_MS, start, end, buckets, priced: measured && !unpriced.length } };
}
