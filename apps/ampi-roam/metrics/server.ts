// Owner and worker use disjoint contracts. Server-local index access never starts a worker.
import { join } from "node:path";
import {
	allow,
	BACKGROUND_CONTEXT,
	reportError,
	checkValue,
	constant,
	deny,
	type Ctx,
	type CallerKey,
	type FacetHost,
	type FacetSelf,
	forbidden,
	invalid,
	isChordError,
	method,
	obj,
	type PiRoamPrincipal,
	RolePlaces,
	SessionId,
} from "@earendil-works/pi-roam/v1";
import { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import {
	admitOwner,
	callerKey,
	ServerRuntime,
	SessionAccess,
} from "@earendil-works/pi-roam/v1/server";
import { SessionRemoved } from "@earendil-works/pi-roam/v1/server/sessions";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { ampiPlugin } from "../plugin.ts";
import {
	AvailableBookmark,
	FeedBatch,
	FeedTrim,
	Metrics,
	MetricsFeed,
	TimelineQuery,
	TimelineResult,
} from "./contract.ts";
import { MetricsDatabase } from "./database.ts";

const Index = ampiPlugin.local("metrics-index", {
	version: 3,
	params: {},
	members: {
		bookmark: method(
			obj({ session: SessionId, conversation: ConversationKey }),
			AvailableBookmark,
		),
		index: method(
			obj({ session: SessionId, batch: FeedBatch }),
			AvailableBookmark,
		),
		trim: method(
			obj({ session: SessionId, trim: FeedTrim }),
			AvailableBookmark,
		),
		remove: method(obj({ session: SessionId })),
		timeline: method(TimelineQuery, TimelineResult),
	},
});

export function installMetricsServer(
	host: FacetHost<PiRoamPrincipal>,
	facet: FacetSelf,
) {
	facet.contribute(SessionRemoved, async (session, ctx) => {
		await (await ctx.get(Index, {})).remove({ session }, ctx);
	});
	host.serve(Index, (_params, self) => {
		const runtime = self.registry(ServerRuntime);
		const handle = self.open(
			async () => {
				const db = new MetricsDatabase(
					join(runtime.value.dataDir, "server", "hc.ampi.metrics.sqlite"),
				);
				// Expire by event time, not by cursor order. Yield between chunks after long offline periods.
				let timer: ReturnType<typeof setTimeout>;
				function sweep() {
					let backlog = false;
					try {
						backlog = db.prune() > 0;
					} catch (error) {
						reportError(
							"AmPi: metrics expiry failed",
							error,
							BACKGROUND_CONTEXT,
						);
					}
					timer = setTimeout(sweep, backlog ? 50 : 60_000);
				}
				sweep();
				return { db, stop: () => clearTimeout(timer) };
			},
			({ db, stop }) => {
				stop();
				db.close();
			},
		);
		return {
			bookmark: async ({ session, conversation }) =>
				handle.value.db.bookmark(session, conversation),
			index: async ({ session, batch }) =>
				handle.value.db.index(session, batch),
			trim: async ({ session, trim }) => handle.value.db.trim(session, trim),
			remove: async ({ session }) => {
				handle.value.db.remove(session);
				return null;
			},
			timeline: async ({ sessions }) => handle.value.db.timeline(sessions),
		};
	});
	host.serve(
		MetricsFeed,
		(_params, _principal, { session }, self) => {
			const index = self.get(Index, {});
			return {
				bookmark: ({ conversation }, ctx) =>
					index.bookmark({ session, conversation }, ctx),
				index: (batch, ctx) => index.index({ session, batch }, ctx),
				trim: (trim, ctx) => index.trim({ session, trim }, ctx),
			};
		},
		{
			admit: (_, p) =>
				constant(
					p.kind === "worker"
						? allow({ session: p.session })
						: deny("AmPi: worker required"),
				),
		},
	);
	host.serve(
		Metrics,
		(_params, principal, _admitted, self) => {
			if (principal.kind !== "person") throw forbidden("AmPi: owner required");
			const index = self.get(Index, {});
			const runtime = self.registry(ServerRuntime);
			const key = callerKey(principal);
			return {
				timeline: async (args, ctx) => {
					if (checkValue(TimelineQuery, args) !== undefined)
						throw invalid("args", "AmPi: invalid timeline query");
					return runtime.value.host.root(
						async (root) => {
							const checks = await Promise.all(
								[...new Set(args.sessions)].map((session) =>
									liveRead(root, key, session),
								),
							);
							try {
								const visible = checks
									.filter((check) => check !== undefined)
									.filter((check) => check.readable());
								const result = await index.timeline(
									{ sessions: visible.map((check) => check.session) },
									ctx,
								);
								if (visible.some((check) => !check.readable()))
									throw forbidden("AmPi: session access changed");
								return result;
							} finally {
								await Promise.all(checks.map((check) => check?.listed.stop()));
							}
						},
						ctx,
						{ principal },
					);
				},
			};
		},
		{ admit: admitOwner },
	);
}

/** Keep both live grants through the snapshot, even if they change during the query. */
async function liveRead(
	root: Ctx<PiRoamPrincipal>,
	key: CallerKey,
	session: SessionId,
) {
	try {
		// Validate the ID as an actual session before asking for its subtree. Never scan a supplied project.
		const access = await root.get(SessionAccess, {
			session,
			callerKey: key,
		});
		const canRead = () =>
			access.state.value.kind === "live" &&
			access.answer.value?.ticks.includes("read") === true;
		if (!canRead()) return undefined;
		const place = await root.get(RolePlaces, {
			under: session,
			kind: SessionWorkspace.name,
			containers: false,
			makes: "",
			activity: false,
		});
		const listed = await place.list.watch(root);
		return {
			session,
			listed,
			readable: () =>
				canRead() &&
				place.state.value.kind === "live" &&
				place.list.value.rows[0]?.workspace === session,
		};
	} catch (error) {
		if (isChordError(error, "forbidden")) return undefined;
		throw error;
	}
}
