// HC Auto Compact (MIT, © 2026 deephbz). Policy from packages/hc-auto-compact/src/method-engine.mjs
// and auto-compact-durable@68595f725 src/{index,keepset}.ts. Durable owns selection, input and placement.
import { createHash, randomUUID } from "node:crypto";
import {
	CompactionEntry,
	type CompactionHooks,
	CompactionTask,
	type ContextView,
	type Extension,
	type HookApi,
	GenerationTask,
	hook,
} from "@earendil-works/p4/v1/worker";
import { compile } from "./compile.ts";
import { minTrigger, triggerFloor, TOO_SMALL } from "./floor.ts";
import { createFork, ForkFailure, matchesPlanner, planner, requestEstimate, SKIP } from "./fork.ts";
import { PlanError, prepare } from "./keep.ts";
import type { Budget, Cut, Port, Reading } from "./types.ts";

const claim = "hc.ampi.dispatch.v1";
const result = "hc.ampi.plan.v1";
const decline = { kind: "decline" } as const;
type Reply = Awaited<ReturnType<ReturnType<typeof createFork>["plan"]>>;
type Memo = { key: string; reading: Reading; summary?: string; overhead?: number };

function eligible(b: Budget | undefined): b is Budget {
	// fork.ts owns the planner table; the port verifies the held provider's native kind.
	if (!b?.provider || !planner(b)) return false;
	try {
		// The port owns actual native policy and held-provider admission.
		const expected = compile({ ...b, enabled: true, keepRecent: 0 }, b, b.revision);
		return b.trigger === expected.trigger && b.backgroundTokens === expected.backgroundTokens;
	} catch { return false; }
}

// A valid cut may still lack a matching live request or enough planner headroom.
function safeSkip(reason: string | undefined) {
	return reason === SKIP.stale || reason === SKIP.prefix || reason === SKIP.small;
}

function digest(value: unknown) {
	return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

// Durable reorders results by call and moves the initial system message in view.messages.
// Compare the effective contributions, not raw entries alone: a later edit can change an earlier input.
function projection(messages: Cut["messages"]) {
	const results: string[] = [];
	const rest = messages.filter(m => {
		if (m.role !== "toolResult") return true;
		results.push(digest(m));
		return false;
	});
	return digest([rest, results.sort()]);
}

function parse(text: string): unknown {
	const body = text.trim();
	const source = /^```(?:json)?\s*\n([\s\S]*)\n```$/i.exec(body)?.[1] ?? body;
	try { return JSON.parse(source); }
	catch { throw new PlanError("Invalid planner JSON"); }
}

const messageSize = (m: Cut["messages"][number]) => Math.ceil(JSON.stringify(m).length / 3.5);
function systemTokens(messages: Cut["messages"]) {
	let tokens = 0;
	for (const m of messages) if (m.role === "system") tokens += messageSize(m);
	return tokens;
}

// Count active contributions even if another hook changed the provider request.
function measure(view: ContextView, start: number) {
	let tail = 0, system = 0;
	for (const [i, group] of view.contributions.entries()) {
		system += systemTokens(group);
		if (i >= start) for (const m of group) if (m.role !== "system") tail += messageSize(m);
	}
	return { tail, system };
}

// floor.ts's inclusive rule: the installed context must stay at most trigger - 1.
function fits(view: ContextView, start: number, summary: string, overhead: number, limit: number) {
	const { tail, system } = measure(view, start);
	return limit >= minTrigger({ recent: tail, cap: Math.ceil(summary.length / 3.5), promptEstimate: Math.max(system, overhead) });
}

export function createEngine(port: Port): Extension {
	const fork = createFork();
	// Durable passes the same runtime to both hooks (generation.ts). Keep only a size, even before Apply.
	const systems = new WeakMap<HookApi, number>();
	const busy = new Set<number>();
	const suspended = new Map<number, number>();

	const beforeCompact: CompactionHooks["beforeCompact"] = async (cut, api, ctx) => {
		if (cut.reason !== "threshold") return undefined;
		const id = api.conversationId;
		const b = port.current(id);
		if (!eligible(b)) {
			// Ownership can disappear while a paid task is recovering. Do not silently
			// give its selection to the native summarizer for another paid request.
			return await api.memo<string>(claim, ctx) === undefined ? undefined : decline;
		}
		if (busy.has(id) || suspended.get(id) === b.revision) return decline;
		busy.add(id);
		const { revision } = b;
		const policy = digest(b);
		const valid = () => !ctx.abortSignal?.aborted && digest(port.current(id) ?? null) === policy;
		const reading: Reading = {
			task: api.taskId, firstKept: cut.firstKept, status: "declined",
			prefixMatched: false, kept: [], dropped: [],
		};
		async function stop(cause: string, uncertain = false) {
			if (uncertain) suspended.set(id, revision);
			await port.report(id, { ...reading, status: uncertain ? "uncertain" : "declined", cause }, revision).catch(() => {});
			return decline;
		}

		let outstanding = false;
		try {
			const start = cut.entries.length;
			const prefix = digest(cut.entries);
			const messages = projection(cut.messages);
			const active = async () => {
				if (!valid()) return SKIP.canceled;
				const ref = (await api.agent(ctx)).model;
				if (ref?.provider !== b.provider || ref.modelId !== b.model) return SKIP.ineligible;
				const view = await port.context(id, ctx);
				const model = api.models.getModel(b.provider, b.model);
				if (!valid()) return SKIP.canceled;
				if (!matchesPlanner(model, b)) return SKIP.ineligible;
				if (!start || !cut.messages.length || !view || view.entries[start]?.id !== cut.firstKept) return SKIP.noCut;
				if (digest(view.entries.slice(0, start)) !== prefix ||
					projection(view.contributions.slice(0, start).flat()) !== messages) return SKIP.prefix;
				return view;
			};
			const initial = await active();
			if (typeof initial === "string") return await stop(initial);
			const selection = (view: ContextView) =>
				digest([policy, prefix, messages, cut.firstKept, view.contributions.slice(0, start)]);
			const key = selection(initial);
			let memo = await api.memo<Memo>(result, ctx);
			if (!memo) {
				// Before any paid call: if the tail, the prompt and the planner's whole output cap cannot fit
				// under the trigger, skip the planner. Native compaction runs; "declined" does not latch.
				const { tail, system } = measure(initial, start);
				// Both the active system message and the captured system/tool framing must fit.
				const maxOverhead = b.trigger - triggerFloor({ ...b, keepRecent: tail, plannerCap: planner(b)!.cap, overhead: 0 });
				if (system > maxOverhead) {
					if (await api.memo<string>(claim, ctx) !== undefined) return await stop("Unresolved dispatch", true);
					await port.report(id, { ...reading, status: "declined", cause: TOO_SMALL }, revision);
					const latest = await active();
					return typeof latest === "string" ? await stop(latest) : undefined;
				}
				const prepared = prepare(cut, b.working, b.keepset);
				// A durable first-writer claim BEFORE dispatch. Recovery in the gap cannot infer
				// whether a request was billed. Never fill that gap with a second request.
				const nonce = randomUUID();
				if (await api.memo<string>(claim, nonce, ctx) !== nonce) return await stop("Unresolved dispatch", true);
				if (!valid()) return await stop(SKIP.canceled);
				outstanding = true;
				let reply: Reply | undefined;
				try {
					const baseline = initial.head?.kind === CompactionEntry.kind ? initial.messages[0] : undefined;
					reply = await fork.plan({ ...cut, baseline, maxOverhead }, api, ctx, b, prepared.prompt, valid);
				} catch (error) {
					if (!(error instanceof ForkFailure) || error.kind === "uncertain")
						return await stop("Planner outcome unknown", true);
					if (error.usage) Object.assign(reading, error.usage, { prefixMatched: true });
					if (!valid()) return await stop(SKIP.canceled);
					if (error.kind === "declined") {
						// A missing/changed live prefix does not invalidate Durable's own cut. Memoize
						// the pre-dispatch skip, then recheck authority and the cut before native handoff.
						const reason = error.reason;
						if (!safeSkip(reason))
							return await stop(reason === SKIP.canceled ? SKIP.canceled : SKIP.ineligible);
						reading.cause = reason;
					} else {
						reading.status = "fallback";
						reading.cause = error.reason === "length" ? "Planner hit its output cap" : "Planner response rejected";
					}
				}
				if (reply) {
					Object.assign(reading, reply.usage, { prefixMatched: true });
					try {
						const { summary, kept, dropped, carried } = prepared.assemble(parse(reply.text));
						if (!b.keepset) reading.cause = "Keepset off";
						else if (!kept.length) {
							reading.cause = prepared.offered
								? `Planner chose none of ${prepared.offered} eligible tool results`
								: "No eligible tool results";
						}
						memo = {
							key, summary, overhead: reply.overhead,
							reading: {
								...reading, status: "planned", kept, carried,
								...(b.keepset && { offered: prepared.offered, dropped }),
							},
						};
					} catch (error) {
						reading.status = "fallback";
						reading.cause = error instanceof PlanError ? error.message : "Invalid summary or keepset format";
					}
				}
				if (!valid()) return await stop(SKIP.canceled);
				memo = await api.memo<Memo>(result, memo ?? { key, reading }, ctx);
				outstanding = false;
			}
			if (memo.key !== key) return await stop(SKIP.prefix);
			Object.assign(reading, memo.reading);
			const check = async () => {
				const view = await active();
				if (typeof view === "string") return view;
				if (selection(view) !== key) return SKIP.prefix;
				if (memo.summary && !fits(view, start, memo.summary, memo.overhead!, b.trigger)) {
					reading.status = "fallback";
					reading.cause = "Summary, tail and prompt exceed trigger";
				}
			};
			const before = await check();
			if (before) return await stop(before);
			await port.report(id, { ...reading }, revision);
			// Reporting can yield. Re-read immediately before handing the decision to Durable.
			const planned = reading.status === "planned";
			const after = await check();
			if (after) return await stop(after);
			if (planned && reading.status === "fallback") return await stop(SKIP.prefix);
			// Durable completes a decline without a summary. Only a verified skip or a recorded
			// fallback yields to the native summarizer. Never do so after losing authority.
			if (reading.status === "fallback") return undefined;
			if (reading.status === "declined" && safeSkip(reading.cause)) return undefined;
			return planned && memo.summary ? { kind: "summary", summary: memo.summary } : decline;
		} catch {
			if (ctx.abortSignal?.aborted) return await stop(SKIP.canceled);
			return outstanding ? await stop("Planner outcome unknown", true) : await stop(SKIP.ineligible);
		} finally {
			busy.delete(id);
		}
	};

	return {
		name: "hc.ampi.continuity",
		hooks: [
			hook(GenerationTask, {
				beforeRequest(request, api, ctx) {
					const id = api.conversationId;
					try {
						const b = port.current(id);
						if (eligible(b) && suspended.get(id) !== b.revision) fork.observe(request.messages, api, ctx, b);
						else fork.clear(id);
					} catch { fork.clear(id); }
					if (port.estimate) {
						try { systems.set(api, systemTokens(request.messages)); }
						catch { systems.delete(api); }
					}
					return undefined;
				},
				async beforeProviderRequest(request, api, ctx) {
					const id = api.conversationId;
					try {
						const b = port.current(id);
						if (eligible(b) && suspended.get(id) !== b.revision) await fork.capture(request, api, ctx, b);
						else fork.clear(id);
					} catch { fork.clear(id); }
					const system = systems.get(api);
					if (system !== undefined && !ctx.abortSignal?.aborted) {
						try {
							const estimate = requestEstimate(request, system);
							if (estimate) port.estimate?.(id, estimate);
						} catch { /* Unsupported framing: no forecast from this request. */ }
					}
					return undefined;
				},
			}),
			hook(CompactionTask, { beforeCompact }),
		],
	};
}
