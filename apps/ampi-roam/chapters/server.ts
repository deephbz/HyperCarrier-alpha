// Let the owner ask only where they may already read and send. All three grants and the caller's link
// stay live through the worker call. Never relay an exception or a provider diagnostic to the page.
import {
	checkValue,
	type Ctx,
	type FacetHost,
	forbidden,
	type PiRoamPrincipal,
	type Reference,
	until,
	type Watchable,
	withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import {
	admitOwner,
	callerKey,
	OwnerAccess,
	ServerRuntime,
	SessionAccess,
	WorkerRunners,
} from "@earendil-works/pi-roam/v1/server";
import { BACKGROUND_CONTEXT, bool, int, json, method, nullable, obj, queries, query, SessionId, type Static, str } from "@earendil-works/pi-roam/v1";
import { ConversationChoice } from "@earendil-works/pi-roam/v1/sessions";
import { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { ampiPlugin } from "../plugin.ts";
import {
	BuildInput,
	type BuildResult,
	ChapterWriter,
	ChapterBuild,
	ChapterNeeds,
	ChapterOverview,
	NEEDS_LIMITS,
	type NeedsOverview,
} from "./contract.ts";

type Target = { session: SessionId; conversation: ConversationKey };
type Root = Ctx<PiRoamPrincipal>;

// The server's copy of each conversation's Arc head, written when a Build it mediated settles. No prose,
// only counts and times. One row per conversation: the receipt is the conversation's, not a person's.
// There is no session-removal hook, so every read filters by the reader's live Read.
const stored = { session: SessionId, conversation: ConversationKey, needs: int({ min: 0 }), oldestAt: nullable(str()),
	builtAt: str(), through: int({ min: 0 }), revision: int({ min: 0 }) };
const StoredHead = obj(stored);
type StoredHead = Static<typeof StoredHead>;
const Heads = ampiPlugin.table("chapter-overview-heads", {
	version: 1, key: ["session", "conversation"], indexes: { recent: ["builtAt"] },
	columns: { session: str<SessionId>(), conversation: str<ConversationKey>(), builtAt: str(), revision: int(),
		head: json(StoredHead, { version: 1 }) },
});
export const OverviewStore = ampiPlugin.local("chapter-overview-store", {
	version: 1, params: {}, members: {
		recent: queries(StoredHead, { all: obj({}) }),
		/** Upsert unless the stored head comes from a newer snapshot revision. */
		put: method(StoredHead, bool()),
	},
});
function installOverviewStore(host: FacetHost<PiRoamPrincipal>) {
	host.serve(OverviewStore, (_, self) => {
		const table = self.table(Heads);
		return {
			recent: self.queries(table, { reads: ["head"], map: row => row.head }, {
				all: (_: Record<never, never>) => query(Heads).orderBy(row => row.builtAt, "desc"),
			}),
			put: (head, ctx) => self.tx(async tx => {
				const { session, conversation, builtAt, revision } = head;
				const old = await tx.get(table, { session, conversation });
				if (old && old.revision > revision) return false;
				tx.put(table, { session, conversation, builtAt, revision, head });
				return true;
			}, ctx),
		};
	});
}

/** The session's saved heads from its running worker, or why staleness was not checked. Never starts a worker. */
async function workerHeads(root: Root, session: SessionId, running: (session: SessionId) => boolean) {
	if (!running(session)) return { kind: "not-running" } as const;
	const active = withAbortSignal(AbortSignal.any([AbortSignal.timeout(NEEDS_LIMITS.timeoutMs),
		...(root.abortSignal ? [root.abortSignal] : [])]), root);
	try {
		return { kind: "read", ...(await (await root.get(ChapterNeeds, { session })).heads({}, active)) } as const;
	} catch (error) {
		if (root.abortSignal?.aborted) throw error;
		return { kind: "unanswered" } as const;
	}
}

/** Whether the person may Read the session now. An unknown, removed or unreadable session look the same. */
async function readable(root: Root, key: ReturnType<typeof callerKey>, session: SessionId) {
	try {
		const access = await root.get(SessionAccess, { session, callerKey: key });
		const answer = await until(access.answer, value => value !== undefined,
			withAbortSignal(AbortSignal.timeout(NEEDS_LIMITS.timeoutMs), root));
		return answer?.ticks.includes("read") === true;
	} catch (error) {
		if (root.abortSignal?.aborted) throw error;
		return false;
	}
}

/** A conversation archived since its Build no longer needs the owner, as in the worker's own read. */
async function archived(root: Root, session: SessionId, conversation: ConversationKey) {
	try {
		const choice = await root.get(ConversationChoice, { session, conversation });
		return (await until(choice.archived, value => value !== undefined,
			withAbortSignal(AbortSignal.timeout(NEEDS_LIMITS.timeoutMs), root))) === true;
	} catch (error) {
		if (root.abortSignal?.aborted) throw error;
		return false;
	}
}

export function installChapterServer(host: FacetHost<PiRoamPrincipal>) {
	installOverviewStore(host);
	host.serve(ChapterOverview, (_params, principal, _admitted, self) => {
		if (principal.kind !== "person") throw forbidden("AmPi: owner only");
		const runtime = self.registry(ServerRuntime);
		const runners = self.registry(WorkerRunners);
		const store = self.get(OverviewStore, {});
		const key = callerKey(principal);
		return {
			needs: (_, ctx) => runtime.value.host.root(async (root): Promise<NeedsOverview> => {
				const page = await store.recent.all.page({}, NEEDS_LIMITS.heads, root);
				const bySession = new Map<SessionId, StoredHead[]>();
				for (const head of page.items) bySession.set(head.session, [...(bySession.get(head.session) ?? []), head]);
				const sessions = [...bySession.keys()].slice(0, NEEDS_LIMITS.sessions);
				const out: NeedsOverview = { sessions: [], checked: 0, notRunning: 0, unanswered: 0,
					truncated: page.next !== undefined || bySession.size > sessions.length };
				const states = runners.value?.state() ?? {};
				const running = (session: SessionId) => states[session]?.status === "running";
				const results = await Promise.all(sessions.map(async session => {
					if (!(await readable(root, key, session))) return;
					// The server, not the owner, asks the worker: ChapterNeeds admits only the server.
					const live = await runtime.value.host.root(server => workerHeads(server, session, running), root);
					if (!(await readable(root, key, session))) return; // Read may be lost while the worker answered.
					return { session, live, saved: bySession.get(session)! };
				}));
				for (const result of results) {
					if (!result) continue;
					const { session, live, saved } = result;
					if (live.kind === "read") {
						out.checked++;
						// The worker's heads are its own receipts now: newer than a missed write, archived ones left out.
						const fresh = new Map(live.heads.map(head => [head.conversation, head]));
						for (const { stale, ...head } of live.heads) {
							out.sessions.push({ session, ...head, stale });
							void store.put({ session, ...head }, BACKGROUND_CONTEXT).catch(() => {});
						}
						// Past the worker's bound, keep saved rows it did not return; otherwise those are gone or archived.
						if (live.truncated) {
							out.truncated = true;
							for (const head of saved) if (!fresh.has(head.conversation)) out.sessions.push({ ...head, stale: null });
						}
						continue;
					}
					if (live.kind === "not-running") out.notRunning++;
					else out.unanswered++;
					const open = await Promise.all(saved.map(async head => (await archived(root, session, head.conversation)) ? undefined : head));
					for (const head of open) if (head) out.sessions.push({ ...head, stale: null });
				}
				return out;
			}, ctx, { principal }),
		};
	}, { admit: admitOwner });
	host.serve(
		ChapterBuild,
		(_params, principal, _admitted, self) => {
			if (principal.kind !== "person") throw forbidden("AmPi: owner only");
			const runtime = self.registry(ServerRuntime);
			const key = callerKey(principal);
			async function call<T>(
				{ session, conversation }: Target,
				ctx: Ctx<PiRoamPrincipal>,
				fail: T,
				fn: (
					worker: Reference<typeof ChapterWriter>,
					root: Ctx<PiRoamPrincipal>,
				) => Promise<T>,
				// What the owner learns when a guard refuses, before the worker is reached.
				denied: T = fail,
			): Promise<T> {
				let admitted = false;
				const stop = new AbortController();
				const active = withAbortSignal(
					AbortSignal.any([
						AbortSignal.timeout(330_000),
						stop.signal,
						...(ctx.abortSignal ? [ctx.abortSignal] : []),
					]),
					ctx,
				);
				const cancel = () => stop.abort();
				async function guard<V>(
					source: Watchable<V>,
					valid: (v: V) => boolean,
				) {
					if (!valid(await until(source, (v) => v !== undefined, active)))
						throw forbidden("AmPi: unavailable");
					void until(source, (v) => !valid(v), active).then(cancel, cancel);
				}
				try {
					const access = await ctx.get(SessionAccess, {
						session,
						callerKey: key,
					});
					const owner = await ctx.get(OwnerAccess, { callerKey: key });
					await Promise.all([
						guard(owner.owner, Boolean),
						guard(
							access.answer,
							(v) => !!v?.ticks.includes("read") && v.ticks.includes("send"),
						),
					]);
					admitted = true;
					return await runtime.value.host.root(
						async (root) =>
							fn(
								await root.get(ChapterWriter, { session, conversation }),
								root,
							),
						active,
					);
				} catch {
					return admitted ? fail : denied;
				} finally {
					cancel();
				}
			}
			return {
				preview: (target, ctx) =>
					call(target, ctx, null, (worker, root) => worker.preview({}, root), {
						unavailable: "no-access",
					} as const),
				build: ({ session, conversation, ...input }, ctx) => {
					if (checkValue(BuildInput, input) !== undefined)
						throw forbidden("AmPi: invalid build");
					return call<BuildResult>(
						{ session, conversation },
						ctx,
						{ status: "uncertain", revision: input.revision },
						async (worker, root) => {
							const result = await worker.build(input, root);
							// The worker just ran this Build, so asking it starts nothing. A missed write heals at the
							// next Overview read of a running worker; it never changes the Build's result.
							if (result.status !== "busy" && result.status !== "stale" && result.status !== "empty") {
								try {
									const head = await (await root.get(ChapterNeeds, { session })).head({ conversation }, root);
									if (head) {
										const { stale: _, ...saved } = head;
										await (await root.get(OverviewStore, {})).put({ ...saved, session }, root);
									}
								} catch (error) {
									if (root.abortSignal?.aborted) throw error;
								}
							}
							return result;
						},
					);
				},
			};
		},
		{ admit: admitOwner },
	);
}
