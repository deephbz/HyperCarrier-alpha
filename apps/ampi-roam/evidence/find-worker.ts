// Read the same native pages as the person, locally. A partial pass never advances the caller's cursor.
import { setImmediate } from "node:timers/promises";
import { checkValue, constant, deny, type FacetHost, type PiRoamPrincipal, withTicks } from "@earendil-works/pi-roam/v1";
import { AgentConversation } from "@earendil-works/pi-roam/v1/sessions";
import { admitBySessionAccess, WorkerRuntime } from "@earendil-works/pi-roam/v1/worker";
import { ownerInput } from "./assessment.ts";
import { FindHistory, FindQuery, FindResult, OwnerSeek, SeekQuery, SeekResult, seekLimits } from "./find-contract.ts";
import { type EvidenceTarget, project } from "./projection.ts";
import { type Position, type ReadPage, scan } from "./scan.ts";

function failed(): FindResult {
	return { stop: "failed", scanned: 0, hits: [] };
}

export async function findPass(
	target: EvidenceTarget,
	input: FindQuery,
	read: ReadPage,
	signal: AbortSignal,
): Promise<FindResult> {
	if (
		checkValue(FindQuery, input) !== undefined ||
		!input.query.trim() ||
		(input.before !== undefined && input.before > input.through)
	)
		return failed();
	let position: Position = { through: input.through, scanned: 0, hits: [] };
	if (input.before !== undefined) position.before = input.before;
	try {
		const stop = await scan(
			target,
			input.query,
			position,
			async (query, signal) => {
				// Let pending cancellation, grant changes and other worker traffic run before the next read.
				if (position.scanned) await setImmediate(undefined, { signal });
				signal.throwIfAborted();
				return read(query, signal);
			},
			signal,
			(next) => {
				position = next;
			},
		);
		if (signal.aborted || stop === "cancelled" || stop === "failed") return failed();
		const { scanned, hits, before } = position;
		const result = before === undefined ? { scanned, hits, stop } : { scanned, hits, stop, before };
		return checkValue(FindResult, result) === undefined ? result : failed();
	} catch {
		return failed();
	}
}

/**
 * One bounded seek for the nearest owner message past `from`, on native pages read in order. A page that does not
 * start at the anchor or skips backwards fails the call: a result never claims "none" over entries it did not see.
 */
export async function seekPass(
	target: EvidenceTarget,
	input: SeekQuery,
	read: ReadPage,
	signal: AbortSignal,
): Promise<SeekResult> {
	if (checkValue(SeekQuery, input) !== undefined) return { kind: "failed" };
	const older = input.direction === "older";
	let anchor = input.from;
	let scanned = 0;
	const max = input.max ?? seekLimits.pages * seekLimits.pageSize;
	let bytes = 0;
	const encoder = new TextEncoder();
	try {
		for (let pages = 0; pages < seekLimits.pages; pages++) {
			if (pages) await setImmediate(undefined, { signal });
			signal.throwIfAborted();
			const page = await read(
				older
					? { maxEntry: anchor, order: "descending", limit: seekLimits.pageSize }
					: { minEntry: anchor, order: "ascending", limit: seekLimits.pageSize },
				signal,
			);
			signal.throwIfAborted();
			// Oldest first in either order; the anchor is the known edge, carried and skipped.
			const entries = page.items as Parameters<typeof project>[1][];
			if (entries.length > seekLimits.pageSize || entries.at(older ? -1 : 0)?.id !== anchor) return { kind: "failed" };
			bytes += encoder.encode(JSON.stringify(page)).byteLength;
			const fresh = older ? entries.slice(0, -1).reverse() : entries.slice(1);
			for (const [i, entry] of fresh.entries()) {
				const previous = i === 0 ? anchor : fresh[i - 1]!.id;
				if (older ? entry.id >= previous : entry.id <= previous) return { kind: "failed" };
				scanned++;
				if (ownerInput(project(target, entry))) return { kind: "found", entry: entry.id, scanned, anchor, page };
				if (scanned >= max)
					return i === fresh.length - 1 && !page.more
						? { kind: "none", scanned }
						: { kind: "more", from: entry.id, scanned };
			}
			const last = fresh.at(-1)?.id;
			if (!page.more || last === undefined) return { kind: "none", scanned };
			anchor = last;
			if (bytes >= seekLimits.bytes) return { kind: "more", from: anchor, scanned };
		}
		return { kind: "more", from: anchor, scanned };
	} catch {
		return { kind: "failed" };
	}
}

export function installFindWorker(host: FacetHost<PiRoamPrincipal>): void {
	const admit = admitBySessionAccess(FindHistory);
	// Shared across people and conversations in this worker. No queue of searches after navigation.
	let active = 0;
	host.serve(
		FindHistory,
		(target) => ({
			find: async (input, ctx) => {
				if (active >= 2 || ctx.abortSignal?.aborted) return failed();
				active++;
				try {
					const ref = await ctx.get(AgentConversation, target);
					const live = () => ref.state.value.kind === "live" && withTicks(ref, "read");
					const result = await findPass(
						target,
						input,
						async (query) => {
							const read = live();
							if (!read) throw new Error("Read unavailable");
							return read.entries(query, ctx);
						},
						ctx.abortSignal ?? new AbortController().signal,
					);
					return !ctx.abortSignal?.aborted && live() ? result : failed();
				} catch {
					return failed();
				} finally {
					active--;
				}
			},
		}),
		{
			admit: (params, principal, self) =>
				principal.kind === "person" && params.session === self.registry(WorkerRuntime).value.session
					? admit(params, principal, self)
					: constant(deny("Find: only people with Read may search this conversation")),
		},
	);
	const seekAdmit = admitBySessionAccess(OwnerSeek);
	let seeking = 0;
	host.serve(
		OwnerSeek,
		(target) => ({
			seek: async (input, ctx) => {
				if (seeking >= 2 || ctx.abortSignal?.aborted) return { kind: "failed" };
				seeking++;
				try {
					const ref = await ctx.get(AgentConversation, target);
					const live = () => ref.state.value.kind === "live" && withTicks(ref, "read");
					const result = await seekPass(
						target,
						input,
						async (query) => {
							const read = live();
							if (!read) throw new Error("Read unavailable");
							return read.entries(query, ctx);
						},
						ctx.abortSignal ?? new AbortController().signal,
					);
					return !ctx.abortSignal?.aborted && live() ? result : { kind: "failed" };
				} catch {
					return { kind: "failed" };
				} finally {
					seeking--;
				}
			},
		}),
		{
			// The same guard as Find: a person with Read on this session, on its own worker.
			admit: (params, principal, self) =>
				principal.kind === "person" && params.session === self.registry(WorkerRuntime).value.session
					? seekAdmit(params, principal, self)
					: constant(deny("Seek: only people with Read may read this conversation")),
		},
	);
}
