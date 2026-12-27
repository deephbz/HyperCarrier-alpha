// One bounded page of committed entries, newest first while scanning, returned oldest first. The cursor only
// passes entries that were examined, so a byte or row stop never skips one. An entry's rows stay on one page unless it alone exceeds the limit. Pure: the caller supplies the native read.
import type { EntriesPage, EntriesQuery } from "@earendil-works/pi-roam/v1/sessions";
import type { EntryRecord } from "@earendil-works/pi-roam/v1/web";
import { rarebit } from "../evidence/assessment.ts";
import { type EvidenceTarget, project } from "../evidence/projection.ts";
import { clip, LIMITS, type Row, type View, type Window } from "./contract.ts";

export type ReadEntries = (query: EntriesQuery) => Promise<EntriesPage>;
type Part = { type: string; text?: string; id?: string; name?: string; arguments?: unknown };

function said(parts: unknown) {
	if (typeof parts === "string") return parts;
	if (!Array.isArray(parts)) return "";
	return (parts as Part[]).flatMap(p => p.type === "text" && typeof p.text === "string" ? [p.text]
		: p.type === "image" ? ["[image]"] : []).join("\n\n");
}

/** An entry's rows in one view, unclipped. An entry's rows are never split across pages. */
export function rowsOf(target: EvidenceTarget, view: View, entry: EntryRecord): Row[] {
	const row = project(target, entry);
	const message = entry.model?.[0];
	const base = {
		entry: row.source.entry, origin: String(row.source.origin), kind: row.kind, time: row.time === undefined ? null : Math.round(row.time),
		label: row.label, text: "", clipped: false,
	};
	const result = entry.kind === "pi.tool-result" && message?.role === "toolResult" ? message : undefined;
	const answer = result && { part: "result" as const, tool: result.toolName, callId: result.toolCallId, error: result.isError === true, text: said(result.content) };
	if (view === "tools") {
		if (answer) return [{ ...base, ...answer }];
		if (entry.kind !== "pi.assistant" || message?.role !== "assistant") return [];
		return (message.content as Part[]).filter(p => p.type === "toolCall").map(call => ({
			...base, part: "call" as const, tool: String(call.name ?? ""), callId: String(call.id ?? ""), text: JSON.stringify(call.arguments ?? {}),
		}));
	}
	// Another session's agent spoke to this one: part of what was said, under its own role, never a person's.
	const relayed = row.role === "user" && row.author === "agent";
	const voice = { ...(row.role && { role: relayed ? "agent" as const : row.role }), ...(row.author && { author: row.author }) };
	if (view === "rarebit") return rarebit(row) || relayed ? [{ ...base, ...voice, text: row.prose }] : [];
	return [answer ? { ...base, ...answer } : { ...base, ...voice, text: row.prose }];
}

const encoder = new TextEncoder();
const size = (rows: readonly Row[]) => rows.reduce((sum, row) => sum + encoder.encode(JSON.stringify(row)).byteLength + 1, 0);

export async function page(target: EvidenceTarget, view: View, limit: number, before: number | undefined, read: ReadEntries, calls?: number): Promise<Window> {
	const max = Math.max(LIMITS.clip[view], Math.floor(LIMITS.single / limit));
	const kept: Row[][] = [];
	let count = 0, bytes = 2, scanned = 0;
	let cursor = before;
	let rest: number | undefined;
	const done = (stop: Window["stop"]): Window => ({
		rows: kept.reverse().flat(), scanned, more: stop !== "start", truncated: stop === "bytes", stop,
		...(stop !== "start" && cursor !== undefined && { before: cursor }), ...(stop !== "start" && rest !== undefined && { calls: rest }),
	});
	for (let pageNo = 0; pageNo < LIMITS.scanPages; pageNo++) {
		if (cursor !== undefined && cursor <= 1) return done("start");
		const native = await read({ order: "descending", limit: LIMITS.pageSize, ...(cursor !== undefined && { maxEntry: (cursor - 1) as EntryRecord["id"] }) });
		// AgentConversation answers oldest first for either order. A page that is not strictly ascending below the
		// cursor would let the cursor skip entries: fail instead.
		const entries = native.items as EntryRecord[];
		if (entries.length > LIMITS.pageSize) throw new Error("AmPi reach: native page out of bounds");
		for (let i = entries.length - 1; i >= 0; i--) {
			const entry = entries[i]!;
			if (!Number.isSafeInteger(entry.id) || (cursor !== undefined && entry.id >= cursor)) throw new Error("AmPi reach: native page out of order");
			let raw = rowsOf(target, view, entry);
			if (raw.length) {
				if (count && count + raw.length > limit) return done("limit");
				// Resume inside the entry a previous page split: only its first `calls` rows are still unread.
				if (calls !== undefined && scanned === 0 && entry.id + 1 === before) raw = raw.slice(0, calls);
				// One entry with more rows than `limit` is split: its newest rows now, the cursor stays on it.
				if (raw.length > limit) {
					rest = raw.length - limit;
					raw = raw.slice(rest);
				}
				let width = Math.max(1, Math.floor(max / raw.length));
				let rows = raw.map(row => ({ ...row, ...clip(row.text, width) }));
				if (bytes + size(rows) > LIMITS.bytes) {
					if (count) return done("bytes");
					// The first entry alone must fit: narrow its text until it does. The clip mark says what is missing.
					while (bytes + size(rows) > LIMITS.bytes && width > 0) {
						width = Math.floor(width / 2);
						rows = raw.map(row => ({ ...row, ...clip(row.text, width) }));
					}
					if (bytes + size(rows) > LIMITS.bytes) throw new Error("AmPi reach: one entry exceeds the byte cap");
				}
				kept.push(rows);
				count += rows.length;
				bytes += size(rows);
			}
			scanned++;
			if (rest !== undefined) {
				cursor = entry.id + 1;
				return done("limit");
			}
			cursor = entry.id;
			if (count >= limit) return done(i === 0 && !native.more ? "start" : "limit");
		}
		if (!native.more) return done("start");
	}
	return done("scan");
}
