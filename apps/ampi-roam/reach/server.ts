// Reach on the server. Reads and sends act with the machine owner's authority, asked anew at every call: the
// target must be another live session with a model whose agent thing gives the owner Read (and Send to send).
// A send claims its ledger row before crossing to the worker; every later call with that request id only probes.
import { createHash } from "node:crypto";
import {
	allow, checkValue, constant, type Ctx, deny, eq, evolveTable, type FacetHost, type FacetSelf, forbidden, type Host, int, invalid,
	isChordError, json, method, obj, oneOf, type PiRoamPrincipal, PI_WORKSPACE, query, type RolePlaceRow, RolePlaces, type SessionId, type Static,
	str, union, lit, lt, until, withAbortSignal, withTicks,
} from "@earendil-works/pi-roam/v1";
import { type ConversationKey, ConversationKey as Conversation } from "@earendil-works/pi-roam/v1/harness";
import { admitOwner, callerKey, People, ServerRuntime, SessionAccess } from "@earendil-works/pi-roam/v1/server";
import { AgentConversation, AgentKind, ConversationChoice, SessionControl, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { Diagnostics, type ToolResult } from "../diagnostics/contract.ts";
import { ampiPlugin } from "../plugin.ts";
import {
	authorName, durableRequest, LIMITS, ReachAgent, ReachOverview, ReachProbe, ReadInput, type ReadResult, type Refused, SendInput,
	type SendResult, type SessionsResult,
} from "./contract.ts";
import { page } from "./read.ts";

const Sent = obj({ session: str<SessionId>(), conversation: Conversation, whenBusy: oneOf("followUp", "steer"), digest: str(), status: oneOf("uncertain", "accepted") });
type Sent = Static<typeof Sent>;
// `pair` is the directed route the rate bound counts; `id` is the caller's own request identity.
const RowsV1 = ampiPlugin.table("reach-sends", {
	version: 1, key: ["id"], indexes: { by_pair: ["pair", "at"] },
	columns: { id: str(), pair: str(), at: int(), sent: json(Sent, { version: 1 }) },
});
// Rows older than LIMITS.retainMs are dropped, oldest first, a bounded number per new send.
const Rows = evolveTable(RowsV1, t => t.index("by_at", ["at"]));
const Claim = union([
	obj({ kind: lit("claimed") }), obj({ kind: lit("known"), status: oneOf("uncertain", "accepted") }),
	obj({ kind: lit("mismatch") }), obj({ kind: lit("rate"), retryAfterMs: int({ min: 0 }) }),
]);
const ReachLedger = ampiPlugin.local("reach-ledger", {
	version: 1, params: {}, members: {
		claim: method(obj({ id: str(), pair: str(), sent: Sent }), Claim),
		accept: method(obj({ id: str() })),
	},
});

function installLedger(host: FacetHost<PiRoamPrincipal>) {
	host.serve(ReachLedger, (_params, self) => {
		const rows = self.table(Rows);
		return {
			claim: ({ id, pair, sent }, ctx) => self.tx(async (tx): Promise<Static<typeof Claim>> => {
				const old = await tx.get(rows, { id });
				if (old) {
					const { session, conversation, whenBusy, digest, status } = old.sent;
					return old.pair === pair && session === sent.session && conversation === sent.conversation && whenBusy === sent.whenBusy && digest === sent.digest
						? { kind: "known", status } : { kind: "mismatch" };
				}
				const now = Date.now();
				const { items } = await tx.page(rows, query(Rows).where(r => eq(r.pair, pair)).orderBy(r => r.at, "desc"), LIMITS.sends);
				const oldest = items[LIMITS.sends - 1]?.at;
				if (oldest !== undefined && oldest > now - LIMITS.windowMs) return { kind: "rate", retryAfterMs: oldest + LIMITS.windowMs - now };
				const stale = await tx.page(rows, query(Rows).where(r => lt(r.at, now - LIMITS.retainMs)).orderBy(r => r.at, "asc"), 50);
				for (const row of stale.items) tx.delete(rows, { id: row.id });
				tx.put(rows, { id, pair, at: now, sent: { ...sent, status: "uncertain" } });
				return { kind: "claimed" };
			}, ctx),
			accept: ({ id }, ctx) => self.tx(async tx => {
				const row = await tx.get(rows, { id });
				if (row && row.sent.status !== "accepted") tx.put(rows, { ...row, sent: { ...row.sent, status: "accepted" } });
				return null;
			}, ctx),
		};
	});
}

const REASONS = {
	caller: "AmPi reach: only a session's main conversation or its registered, unarchived subagent may reach other sessions",
	target: "AmPi reach: the target must be another live session with a model that the machine owner may read (and send to, for a send)",
	conversation: "AmPi reach: the conversation must be the target's main conversation or one of its registered subagents (unarchived for a send)",
	request: "AmPi reach: this requestId already placed a different message; use a new requestId for new content",
} as const;
const refuse = (code: keyof typeof REASONS): Refused => ({ status: "refused", code, reason: REASONS[code] });

type Root = Ctx<PiRoamPrincipal>;
/** One session as the owner holds it now, or nothing: an unknown, archived or unreadable session look the same. */
async function held(root: Root, key: ReturnType<typeof callerKey>, session: SessionId, tick: "read" | "send") {
	try {
		const access = await root.get(SessionAccess, { session, callerKey: key });
		const answer = await until(access.answer, value => value !== undefined, root);
		const may = () => access.state.value.kind === "live" && access.answer.value?.ticks.includes(tick) === true;
		if (!answer || !may()) return undefined;
		const agent = await root.get(AgentKind.contract, { workspace: session, thing: answer.agentThing });
		// `main` is null until the agent's row is read; a session that never answers is not reachable.
		const main = await until(agent.main, value => value !== undefined && value !== null, withAbortSignal(AbortSignal.timeout(5000), root));
		if (!main) return undefined;
		return { session, agent, main, may };
	} catch (error) {
		if (root.abortSignal?.aborted) throw error;
		return undefined;
	}
}

/**
 * The name of `conversation` when it is the session's main ("Main") or a registered subagent (unarchived unless
 * `archived` is allowed); nothing otherwise.
 */
async function registered(root: Root, at: { session: SessionId; main: ConversationKey }, conversation: ConversationKey, archived: boolean) {
	if (conversation === at.main) return "Main";
	try {
		const choice = await root.get(ConversationChoice, { session: at.session, conversation });
		const [name, gone] = await Promise.all([
			until(choice.name, value => value !== undefined, root), until(choice.archived, value => value !== undefined, root),
		]);
		return name && (archived || !gone) ? name : undefined;
	} catch (error) {
		if (root.abortSignal?.aborted) throw error;
		return undefined;
	}
}

const touched = (row: RolePlaceRow) => row.activity?.touchedAt || row.activity?.madeAt || 0;
/** The sessions the acting person has a role at, newest activity first, without `except`. One look, nothing kept. */
async function listed(root: Root, except?: SessionId) {
	const places = await root.get(RolePlaces, { under: PI_WORKSPACE, kind: SessionWorkspace.name, containers: false, makes: "", activity: true });
	const followed = await places.list.watch(root);
	const { rows, moreAfter } = followed.value;
	await followed.stop();
	const others = rows.filter(row => row.workspace !== except).sort((a, b) => touched(b) - touched(a));
	return { rows: others.slice(0, LIMITS.sessions), truncated: moreAfter || others.length > LIMITS.sessions };
}
/** A session's title as the acting person's lists show it (the source of `sessions`' `name`); nothing when unknown. */
async function titled(root: Root, session: SessionId) {
	try {
		const place = await root.get(RolePlaces, { under: session as string as RolePlaceRow["workspace"], kind: SessionWorkspace.name, containers: false, makes: "", activity: false });
		const followed = await place.list.watch(root);
		const row = followed.value.rows.find(item => item.workspace === session);
		await followed.stop();
		return row?.name;
	} catch (error) {
		if (root.abortSignal?.aborted) throw error;
		return undefined;
	}
}
/** The registered, unarchived subagents: the list is sent only while followed. */
async function subagents(root: Root, agent: NonNullable<Awaited<ReturnType<typeof held>>>["agent"]) {
	const followed = await agent.subagents.watch(root);
	const { rows } = followed.value;
	await followed.stop();
	return rows.slice(0, 100);
}

export function installReachServer(host: FacetHost<PiRoamPrincipal>, _self: FacetSelf): void {
	installLedger(host);
	host.serve(ReachOverview, (_params, principal, _admitted, self) => {
		if (principal.kind !== "person") throw forbidden("AmPi reach: owner required");
		const runtime = self.registry(ServerRuntime);
		const key = callerKey(principal);
		return {
			workers: (_, ctx) => runtime.value.host.root(async root => {
				const { rows, truncated } = await listed(root);
				const sessions = await Promise.all(rows.map(async row => {
					const session = row.workspace as string as SessionId;
					const there = await held(root, key, session, "read");
					return there && { session, workers: (await subagents(root, there.agent)).length };
				}));
				return { truncated, sessions: sessions.filter(item => item !== undefined) };
			}, ctx, { principal }),
		};
	}, { admit: admitOwner });
	host.serve(ReachAgent, (_params, principal, _admitted, self) => {
		if (principal.kind !== "worker") throw forbidden("AmPi reach: session worker required");
		const source = principal.session;
		const runtime = self.registry(ServerRuntime);
		const ledger = self.get(ReachLedger, {});
		// The owner is asked for at each call; nothing about a target outlives the call.
		async function asOwner<T>(ctx: Root, caller: ConversationKey, work: (root: Root, key: ReturnType<typeof callerKey>, server: Host<PiRoamPrincipal>, name: string) => Promise<T | Refused>): Promise<T | Refused> {
			const server = runtime.value.host;
			const owner = await server.root(async root => (await root.get(People, {})).owner({}, root), ctx);
			const person = { kind: "person", person: owner.person, name: owner.name } as const;
			const key = callerKey(person);
			return server.root(async root => {
				const own = await held(root, key, source, "read");
				const name = own && await registered(root, own, caller, false);
				if (!name) return refuse("caller");
				return work(root, key, server, name);
			}, ctx, { principal: person });
		}
		async function target(root: Root, key: ReturnType<typeof callerKey>, session: SessionId, conversation: ConversationKey | undefined, tick: "read" | "send") {
			if (session === source) return refuse("target");
			const there = await held(root, key, session, tick);
			if (!there) return refuse("target");
			const model = await until(there.agent.model, value => value !== undefined, root);
			if (model === null) return refuse("target");
			const chosen = conversation ?? there.main;
			if (!(await registered(root, there, chosen, tick === "read"))) return refuse("conversation");
			return { status: "ok" as const, session, conversation: chosen, may: there.may };
		}
		return {
			sessions: ({ caller }, ctx) => asOwner<SessionsResult>(ctx, caller, async (root, key) => {
				const { rows, truncated } = await listed(root, source);
				const sessions = await Promise.all(rows.map(async row => {
					const session = row.workspace as string as SessionId;
					const there = await held(root, key, session, "read");
					if (!there || (await until(there.agent.model, value => value !== undefined, root)) === null) return undefined;
					const [location, workers] = await Promise.all([
						until(there.agent.location, value => value !== undefined, root), subagents(root, there.agent),
					]);
					return {
						session, name: row.name, project: row.path.slice(1, -1).map(step => step.name).join(" / ") || null,
						folder: location?.folder ?? null, activity: row.activity?.attention ?? "", touchedAt: touched(row), main: there.main,
						workers: workers.map(({ name, conversation, run }) => ({ name, conversation, run: run.kind })),
					};
				}));
				return { status: "ok", truncated, sessions: sessions.filter(item => item !== undefined) };
			}),
			read: ({ caller, ...input }, ctx) => {
				if (checkValue(ReadInput, input) !== undefined) throw invalid("args", "AmPi reach: invalid read");
				return asOwner<ReadResult>(ctx, caller, async (root, key) => {
					const at = await target(root, key, input.session, input.conversation, "read");
					if (at.status !== "ok") return at;
					const { session, conversation } = at;
					try {
						// The owner's own native Read: its admission is live, so losing Read fails the page.
						const feed = await root.get(AgentConversation, { session, conversation });
						const window = await page({ session, conversation }, input.view, input.limit, input.before, query => {
							const read = at.may() && feed.state.value.kind === "live" ? withTicks(feed, "read") : undefined;
							if (!read) throw forbidden("AmPi reach: Read lost");
							return read.entries(query, root);
						}, input.calls);
						if (!at.may()) return refuse("target");
						return { status: "ok", session, conversation, view: input.view, ...window };
					} catch (error) {
						if (isChordError(error, "forbidden")) return refuse("target");
						throw error;
					}
				});
			},
			diagnose: ({ caller, input: { session, conversation, before, compaction } }, ctx) => asOwner<ToolResult>(ctx, caller, async (root, key) => {
				if (session === undefined) return refuse("target");
				const at = await target(root, key, session, conversation, "read");
				if (at.status !== "ok") return at;
				const read = withTicks(await root.get(Diagnostics, { session }), "read");
				if (!read || !at.may()) return refuse("target");
				return compaction === undefined
					? read.report({ conversation: at.conversation, ...(before !== undefined && { before }) }, root)
					: read.summary({ conversation: at.conversation, id: compaction }, root);
			}),
			send: ({ caller, ...input }, ctx) => {
				if (checkValue(SendInput, input) !== undefined || !input.text.trim()) throw invalid("args", "AmPi reach: invalid send");
				const { requestId, whenBusy, text } = input;
				return asOwner<SendResult>(ctx, caller, async (root, key, server, name) => {
					const at = await target(root, key, input.session, input.conversation, "send");
					if (at.status !== "ok") return { ...at, requestId };
					const { session, conversation } = at;
					const id = JSON.stringify([source, caller, requestId]);
					const digest = createHash("sha256").update(text).digest("hex");
					const author = { kind: "agent", session: source, name: authorName(source, await titled(root, source), name) } as const;
					if (!at.may()) return { ...refuse("target"), requestId };
					const claim = await ledger.claim({ id, pair: `${source}>${session}`, sent: { session, conversation, whenBusy, digest, status: "uncertain" } }, root);
					if (claim.kind === "mismatch") return { ...refuse("request"), requestId };
					if (claim.kind === "rate") return {
						status: "refused", code: "rate", requestId, retryAfterMs: claim.retryAfterMs,
						reason: `AmPi reach: at most ${LIMITS.sends} sends per ${LIMITS.windowMs / 60_000} minutes from this session to that session; nothing was placed`,
					};
					const result = (status: "accepted" | "uncertain"): SendResult => ({ status, requestId, target: { session, conversation } });
					if (claim.kind === "known" && claim.status === "accepted") return result("accepted");
					const durable = durableRequest(caller, requestId);
					try {
						// Only the server may place inputs or ask a worker about them: a nested root without the owner.
						const placed = await server.root(async trusted => {
							if (claim.kind !== "claimed") return (await trusted.get(ReachProbe, { session })).admitted({ conversation, source, requestId: durable }, trusted);
							await (await trusted.get(SessionControl, { session })).send({
								conversation, requestId: durable, whenBusy, author,
								text: `AmPi reach message ${JSON.stringify({ from: { session: source, conversation: caller }, requestId })} · reply with hc__ampi__reach__send; a reply is optional\n${text}`,
							}, trusted);
							return true;
						}, root);
						if (!placed) return result("uncertain");
					} catch (error) {
						// Cancellation, a disconnect and Stop do not prove the input was never admitted.
						if (root.abortSignal?.aborted) throw error;
						return result("uncertain");
					}
					await ledger.accept({ id }, root);
					return result("accepted");
				});
			},
		};
	}, { admit: (_, principal) => constant(principal.kind === "worker" ? allow({}) : deny("AmPi reach: worker only")) });
}
