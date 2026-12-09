import { type ReactNode, useCallback, useEffect, useState } from "react";
import type { PiEntry } from "../../../src/shared/protocol.ts";
import { hub, readVersioned } from "../client.ts";

/** "Output shortened · 9 KB": what a card's preview cut, and the source size when known. */
export const shortenedLabel = (what: string, bytes?: number) => bytes ? `${what} shortened · ${Math.max(1, Math.round(bytes / 1024))} KB` : `${what} shortened`;

/** Human-readable byte size badge ("9 KB", "48 KB"). */
export const formatBytes = (bytes?: number) => {
	if (!bytes || bytes <= 0) return "";
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
	return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
};

/**
 * The full projected entry, joined from its pages of one version. The hub sends only its allowed keys, never the native
 * record. A Session that changes during the read restarts it at its newest version, after indexing has had a moment.
 */
export async function fetchEntry(host: string, threadId: string, entry: string, isCancelled?: () => boolean): Promise<PiEntry> {
	return readVersioned(async () => {
		let text = "", offset = 0, version: string | undefined, page;
		do {
			if (isCancelled?.()) throw new DOMException("Aborted", "AbortError");
			page = await hub.request(host, "thread.entry", { threadId, entry, offset, version });
			if (isCancelled?.()) throw new DOMException("Aborted", "AbortError");
			text += page.text; offset = page.next; version = page.version;
		} while (page.more);
		return JSON.parse(text) as PiEntry;
	}, undefined, () => new Promise((done) => setTimeout(() => done(undefined), 250)));
}

// Bounded client LRU for full entries, keyed by (host, threadId, entryId) — NOT sourceVersion, so live tail appends
// never invalidate immutable historical entries. In-flight reads are deduplicated and ref-counted across sibling blocks.
export const MAX_CACHED_ENTRIES = 32;
export const MAX_CACHED_CHARS = 4_000_000;
type CachedEntry = { value: PiEntry; chars: number };
type InFlight = { promise: Promise<PiEntry>; refs: number };

const entryCache = new Map<string, CachedEntry>();
const inFlight = new Map<string, InFlight>();
let cachedChars = 0;

const cacheKey = (host: string, threadId: string, entryId: string) => `${host}\0${threadId}\0${entryId}`;

export function putCachedEntry(host: string, threadId: string, entryId: string, value: PiEntry) {
	putCache(cacheKey(host, threadId, entryId), value);
}

function putCache(key: string, value: PiEntry) {
	const existing = entryCache.get(key);
	if (existing) {
		cachedChars -= existing.chars;
		entryCache.delete(key);
	}
	const chars = JSON.stringify(value).length;
	if (chars > MAX_CACHED_CHARS) return;
	while (entryCache.size >= MAX_CACHED_ENTRIES || cachedChars + chars > MAX_CACHED_CHARS) {
		const oldest = entryCache.keys().next().value;
		if (oldest === undefined) break;
		cachedChars -= entryCache.get(oldest)!.chars;
		entryCache.delete(oldest);
	}
	entryCache.set(key, { value, chars });
	cachedChars += chars;
}

export function getCachedEntry(host: string, threadId: string, entryId: string): PiEntry | undefined {
	const key = cacheKey(host, threadId, entryId);
	const hit = entryCache.get(key);
	if (!hit) return undefined;
	entryCache.delete(key);
	entryCache.set(key, hit);
	return hit.value;
}

export function clearThreadEntryCache(host: string, threadId: string) {
	const prefix = `${host}\0${threadId}\0`;
	for (const [k, v] of entryCache) {
		if (k.startsWith(prefix)) {
			cachedChars -= v.chars;
			entryCache.delete(k);
		}
	}
}

export function entryCacheStats() {
	return { entries: entryCache.size, chars: cachedChars, inFlight: inFlight.size };
}

/**
 * Fetches a full projected entry on demand when `enabled` is true, deduplicating concurrent requests across sibling
 * blocks of the same entry and caching bounded results across collapse/re-expand within the Session.
 */
export function useFullEntry(host: string | undefined, threadId: string | undefined, entryId: string | undefined, enabled: boolean) {
	const canFetch = Boolean(enabled && host && threadId && entryId);
	const key = host && threadId && entryId ? cacheKey(host, threadId, entryId) : "";
	const [stored, setStored] = useState<{ key: string; value: PiEntry } | undefined>(() => {
		if (!canFetch) return undefined;
		const hit = getCachedEntry(host!, threadId!, entryId!);
		return hit ? { key, value: hit } : undefined;
	});
	const [loading, setLoading] = useState(false);
	const [error, setError] = useState("");
	const [attempt, setAttempt] = useState(0);

	const retry = useCallback(() => {
		setError("");
		setAttempt((n) => n + 1);
	}, []);

	useEffect(() => {
		if (!canFetch) {
			setLoading(false);
			setError("");
			return;
		}
		const hit = getCachedEntry(host!, threadId!, entryId!);
		if (hit) {
			setStored({ key, value: hit });
			setLoading(false);
			setError("");
			return;
		}
		let active = true;
		setLoading(true);
		setError("");

		let flight = inFlight.get(key);
		if (!flight) {
			const record: InFlight = { promise: null as unknown as Promise<PiEntry>, refs: 1 };
			inFlight.set(key, record);
			record.promise = fetchEntry(host!, threadId!, entryId!, () => record.refs <= 0)
				.then((full) => {
					if (record.refs > 0) putCache(key, full);
					return full;
				})
				.finally(() => {
					if (inFlight.get(key) === record) inFlight.delete(key);
				});
			flight = record;
		} else {
			flight.refs++;
		}

		flight.promise.then(
			(full) => {
				if (!active) return;
				setStored({ key, value: full });
				setLoading(false);
			},
			(err) => {
				if (!active) return;
				setLoading(false);
				if ((err as { name?: string })?.name === "AbortError") return;
				setError((err as Error).message ?? String(err));
			},
		);

		return () => {
			active = false;
			if (flight) {
				flight.refs = Math.max(0, flight.refs - 1);
				// Remove immediately once unreferenced so a new subscriber starts a fresh request instead of joining an aborting one.
				if (flight.refs === 0 && inFlight.get(key) === flight) inFlight.delete(key);
			}
		};
	}, [canFetch, host, threadId, entryId, key, attempt]);

	return { entry: stored?.key === key ? stored.value : undefined, loading, error, retry };
}

/** A card's shortened part, read in full on open. `show` draws that part of the full entry. */
export function EntryBody({ host, threadId, entry, label = "Preview shortened", show }: { host: string; threadId: string; entry: string; label?: string; show: (entry: PiEntry) => ReactNode }) {
	const [open, setOpen] = useState(false);
	const { entry: full, loading, error, retry } = useFullEntry(host, threadId, entry, open);
	return (
		<details
			className="entry-body"
			open={open}
			onToggle={(e) => {
				const next = e.currentTarget.open;
				if (next !== open) setOpen(next);
			}}
		>
			<summary
				className="disclosure"
				onClick={(e) => {
					e.preventDefault();
					setOpen((v) => !v);
				}}
			>
				{label} · Read source entry
			</summary>
			{open && (
				<>
					{error && <p role="alert">{error} <button type="button" className="btn ghost small" onClick={retry}>Retry</button></p>}
					{full && show(full)}
					{loading && <span role="status">Reading entry…</span>}
				</>
			)}
		</details>
	);
}
