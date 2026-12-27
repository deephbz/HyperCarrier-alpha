// Read-only held feed. Historical windows never replace the live subscription or write a read mark.
import { withAbortSignal } from "@earendil-works/pi-roam/v1";
import { AgentConversation, type EntriesPage, type EntriesQuery } from "@earendil-works/pi-roam/v1/sessions";
import { type ConversationView, type EntryRecord, useAction, useHeld } from "@earendil-works/pi-roam/v1/web";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Adjacent } from "./adjacent.ts";
import { ownerInput } from "./assessment.ts";
import { OwnerSeek, type SeekQuery } from "./find-contract.ts";
import { type EvidenceRow, type EvidenceTarget, project } from "./projection.ts";

type Direction = "older" | "newer";
type Window = { rows: EvidenceRow[]; earlier: boolean; before?: number };
const size = 40;
function rows(target: EvidenceTarget, entries: readonly EntryRecord[]) {
	return entries.map((entry) => project(target, entry));
}

// The bounds are inclusive. Carry the known entry then drop it; IDs need not be contiguous.
export function query(direction: Direction, anchor: EntryRecord["id"]): EntriesQuery {
	return direction === "older"
		? { order: "descending", maxEntry: anchor, limit: size + 1 }
		: { order: "ascending", minEntry: anchor, limit: size + 1 };
}

export function historical(
	target: EvidenceTarget,
	page: EntriesPage,
	direction: Direction,
	anchor: EntryRecord["id"],
): Window | undefined {
	const entries = page.items as EntryRecord[]; // AgentConversation returns Durable entries, oldest first in either direction.
	const older = direction === "older";
	if (entries.at(older ? -1 : 0)?.id !== anchor || entries.length < 2) return undefined;
	return {
		rows: rows(target, older ? entries.slice(0, -1) : entries.slice(1)),
		earlier: !older || page.more,
		...(older ? { before: anchor } : {}),
	};
}

type Cursor = { grant: object; page?: Window; pending?: boolean; failed?: boolean };

/** A seek window: one read of `EntriesQuery.limit`'s max (100), the known anchor entry among them. */
export const SEEK_WINDOW = 99;

/**
 * What a seek for a row found: the entry, now in the shown page; the history's `start` or `end` without one; `stopped`
 * after its windows, the reading place kept, with the entry to continue `from` and the entries it `scanned`; or
 * `failed` (a read failed or another move took over).
 */
export type Seek =
	| { readonly kind: "found"; readonly entry: number }
	| { readonly kind: "start" | "end" }
	| { readonly kind: "stopped"; readonly from: number; readonly scanned: number }
	| { readonly kind: "failed" };
export function useEvidence({ session, conversation }: EvidenceTarget) {
	const hold = useHeld(AgentConversation, { session, conversation }, ["view"]);
	const held = hold.kind === "ready" ? hold.held : undefined;
	const read = held?.can.read;
	const { overlap } = useAction(held);
	const view = held?.data.view as ConversationView | null | undefined;
	const live = useMemo(
		() => rows({ session, conversation }, view?.entries ?? []),
		[session, conversation, view?.entries],
	);
	const [cursor, setCursor] = useState<Cursor>();
	const flight = useRef<Cursor | undefined>(undefined);
	const valid = view && String(view.conversation.id) === conversation ? read : undefined;
	const grant = useMemo(() => ({ read: valid, session, conversation }), [valid, session, conversation]);
	const cache = useMemo(() => new Adjacent<Window>(), [grant]);
	const current = cursor?.grant === grant ? cursor : undefined;
	const page = current?.page;
	const shown = page?.rows ?? live;
	const canOlder = page?.earlier ?? view?.before !== undefined;
	const tail = live.at(-1)?.source.entry;
	const first = shown[0]?.source.entry;
	const last = shown.at(-1)?.source.entry;
	const canNewer = !!page && (last ?? 0) < (tail ?? 0);
	const search = useHeld(OwnerSeek, valid && (canOlder || canNewer) ? { session, conversation } : undefined, []);
	const seeker = search.kind === "ready" ? search.held.can.read : undefined;
	const { overlap: find } = useAction(seeker);
	const runSeek = useCallback(async (input: SeekQuery) => {
		if (!seeker) return;
		const response = await find((ctx) => seeker.seek(input, ctx));
		return response.kind === "done" ? response.value : undefined;
	}, [find, seeker]);
	// A press can beat the first hold. Wait only for this visit's grant; never retry on a later one.
	const waiting = useRef<((run?: typeof runSeek) => void) | undefined>(undefined);
	useLayoutEffect(() => {
		if (search.kind === "loading" || !waiting.current) return;
		waiting.current(runSeek);
		waiting.current = undefined;
	}, [search.kind, runSeek]);
	const load = useCallback((direction: Direction, anchor: EntryRecord["id"]) =>
		cache.read(direction, anchor, async (signal) => {
			if (!valid) return;
			const result = await overlap((ctx) => valid.entries(query(direction, anchor), withAbortSignal(signal, ctx)));
			if (result.kind === "done" && !signal.aborted)
				return historical({ session, conversation }, result.value, direction, anchor);
		}), [cache, valid, session, conversation, overlap]);
	useLayoutEffect(() => {
		setCursor((previous) => {
			if (previous?.grant !== grant) return undefined;
			return previous.pending ? { grant, page: previous.page } : previous;
		});
		return () => {
			waiting.current?.();
			waiting.current = undefined;
			flight.current = undefined;
			cache.clear();
		};
	}, [grant, cache]);
	useEffect(() => {
		if (!valid) return;
		if (canOlder && first) void load("older", first);
		else cache.drop("older");
		if (canNewer && last) void load("newer", last);
		else cache.drop("newer");
	}, [valid, cache, load, canOlder, first, canNewer, last]);
	if (hold.kind === "failed") return { kind: "failed", reason: hold.error } as const;
	if (hold.kind === "loading" || (read && view === undefined)) return { kind: "loading" } as const;
	if (!valid) {
		return { kind: "unavailable", reason: hold.kind === "unavailable" ? hold.why : undefined } as const;
	}
	function latest() {
		flight.current = undefined;
		if (page && page.before === live[0]?.source.entry && page.before !== undefined && page.rows.length <= size)
			cache.seed("older", page.before, page);
		setCursor(undefined);
	}
	// Only a contiguous move can reuse the departing page on a return press. A seek across a gap cannot.
	function back(direction: Direction, next: Window) {
		if (direction === "older") {
			const anchor = next.rows.at(-1)?.source.entry;
			if (anchor) cache.seed("newer", anchor, { rows: shown.slice(0, size), earlier: true });
		} else {
			const anchor = next.rows[0]?.source.entry;
			if (anchor) cache.seed("older", anchor, { rows: shown.slice(-size), earlier: shown.length > size || canOlder, before: anchor });
		}
	}
	async function move(direction: Direction) {
		const anchor = direction === "older" ? first : last;
		if (!anchor || current?.pending || flight.current?.grant === grant) return;
		const hit = cache.at(direction, anchor)?.value;
		if (hit) {
			back(direction, hit);
			setCursor({ grant, page: hit });
			return;
		}
		const request = { grant, page, pending: true };
		flight.current = request;
		setCursor(request);
		const next = await load(direction, anchor);
		if (flight.current !== request) return;
		flight.current = undefined;
		if (next) back(direction, next);
		setCursor((previous) =>
			previous !== request ? previous : next ? { grant, page: next } : { grant, page, failed: true },
		);
	}
	// Try the next page already in memory. Otherwise one worker call searches the remaining budget,
	// returning the matching window along with the hit. A miss or interruption keeps the reading place.
	async function seek(direction: Direction, options: { from?: number; windows: number }): Promise<Seek> {
		const older = direction === "older";
		let from = (options.from as EntryRecord["id"] | undefined) ?? (older ? first : last);
		if (!from || current?.pending || flight.current?.grant === grant) return { kind: "failed" };
		const liveStart = live[0]?.source.entry;
		if (!older && liveStart !== undefined && from >= liveStart) {
			const start = from;
			const hit = live.find((row) => row.source.entry > start && ownerInput(row));
			if (!hit) return { kind: "end" };
			latest();
			return { kind: "found", entry: hit.source.entry };
		}
		const adjacent = options.from === undefined ? cache.at(direction, from)?.value : undefined;
		const scanned = adjacent?.rows.length ?? 0;
		if (adjacent) {
			const hit = older ? adjacent.rows.findLast(ownerInput) : adjacent.rows.find(ownerInput);
			if (hit) {
				back(direction, adjacent);
				setCursor({ grant, page: adjacent });
				return { kind: "found", entry: hit.source.entry };
			}
			from = adjacent.rows.at(older ? 0 : -1)!.source.entry;
			if (older ? !adjacent.earlier : from >= (tail ?? 0)) return { kind: older ? "start" : "end" };
		}
		const request = { grant, page, pending: true };
		flight.current = request;
		setCursor(request);
		const input = { direction, from, max: options.windows * SEEK_WINDOW - scanned };
		const run = search.kind !== "loading" ? runSeek :
			await new Promise<typeof runSeek | undefined>((resolve) => { waiting.current = resolve; });
		if (flight.current !== request) return { kind: "failed" };
		const result = await run?.(input);
		if (flight.current !== request) return { kind: "failed" };
		flight.current = undefined;
		if (result?.kind === "found") {
			const next = historical({ session, conversation }, result.page, direction, result.anchor);
			if (next?.rows.some((row) => row.source.entry === result.entry && ownerInput(row))) {
				setCursor({ grant, page: next });
				return { kind: "found", entry: result.entry };
			}
		}
		setCursor({ grant, page });
		if (result?.kind === "none") return { kind: older ? "start" : "end" };
		if (result?.kind === "more") return { kind: "stopped", from: result.from, scanned: scanned + result.scanned };
		return { kind: "failed" };
	}
	return {
		kind: "ready",
		rows: shown,
		grant,
		latestEntry: live.at(-1)?.source.entry,
		latestOriginal: live.findLast((row) => !!row.role && String(row.source.origin) === conversation)?.source.entry,
		historical: !!page,
		canOlder,
		canNewer,
		pending: !!current?.pending,
		failed: !!current?.failed,
		move,
		seek,
		latest,
	} as const;
}
