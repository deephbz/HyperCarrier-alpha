// One server command, `voice`, for the Pi Voice Mac app: list, read, message, start and stop sessions.
// It runs over the data directory's socket, which only the owner's OS user can open, so it acts as the owner and
// needs no token. Reads and makes go through the owner's own access; inputs carry this plugin as their author, since
// a voice model worded them.
import {
	type Ctx,
	contribute,
	defineFacet,
	type JsonValue,
	obj,
	oneOf,
	opt,
	PI_WORKSPACE,
	type PiRoamPrincipal,
	RolePlaces,
	SelectionList,
	SessionId,
	type Static,
	str,
	unknown,
	until,
	WorkspaceId,
	withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import {
	admitOwner,
	checkValue,
	makeWorkspace,
	ServerCommands,
	ServerRuntime,
	serveSelections,
	Things,
	thingAs,
	type InterfaceHolder,
} from "@earendil-works/pi-roam/v1/server";
import { ConversationChoice, SessionControl, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { ModelProvider } from "@earendil-works/pi-roam/v1/providers";
import { VoiceUsage } from "./contract.ts";
import { geminiToken } from "./gemini.ts";
import { voicePlugin } from "./plugin.ts";
import { readUsage } from "./usage.ts";

const Recent = voicePlugin.selection("recent-sessions", {
	kinds: [SessionWorkspace],
	depth: "everything",
	sort: [{ by: "touchedAt", dir: "desc" }],
});

const Args = obj({
	op: oneOf("sessions", "read", "send", "new", "stop", "places", "gemini"),
	session: opt(SessionId),
	place: opt(WorkspaceId),
	name: opt(str({ min: 1, max: 200 })),
	text: opt(str({ min: 1, max: 20_000 })),
	requestId: opt(str({ min: 1, max: 200 })),
	/** `gemini`: the interaction to make; none, a token for a `BidiGenerateContent` session. */
	setup: opt(unknown()),
});
type Args = Static<typeof Args>;
type C = Ctx<PiRoamPrincipal>;
type AsServer = <T>(fn: (ctx: C) => Promise<T>) => Promise<T>;

/** How long a command waits for a session's worker before it says so. */
const WAIT_MS = 20_000;

async function places(ctx: C, makes: string) {
	const held = await ctx.get(RolePlaces, { under: PI_WORKSPACE, kind: "", containers: false, makes, activity: false });
	try {
		const { rows } = await until(held.list, () => true, ctx);
		const pi = rows[0]?.path[0]?.workspace;
		return rows.map(({ workspace, name }) => ({ place: workspace, name: workspace === pi ? "Global" : name }));
	} finally {
		held.release();
	}
}

async function sessions(ctx: C) {
	const held = await ctx.get(SelectionList, {
		screen: voicePlugin.id("app"),
		selection: Recent.name,
		workspace: PI_WORKSPACE,
	});
	try {
		const { rows } = await until(held.list, () => true, ctx);
		const names = new Map((await places(ctx, "")).map(({ place, name }) => [place as string, name]));
		return rows.slice(0, 60).map((row) => ({
			session: row.row as string,
			name: row.name,
			place: row.parent as string,
			placeName: names.get(row.parent) ?? "",
			status: row.attention === "working" || row.attention === "failed" || row.attention === "needs-you" ? row.attention : "idle",
			main: String(row.summary?.main ?? "1"),
			touchedAt: Number(row.touchedAt),
			answeredAt: Number(row.summary?.answeredAt ?? 0),
		}));
	} finally {
		held.release();
	}
}

function need<T>(value: T | undefined, name: string): T {
	if (value === undefined) throw new Error(`missing ${name}`);
	return value;
}

/**
 * The model of the most recently active session that has one, those in `place` first. A Pi whose session defaults name
 * no model starts new sessions without one, and their first run then fails.
 */
async function recentModel(rows: Awaited<ReturnType<typeof sessions>>, place: string, ctx: C) {
	const near = [...rows.filter((row) => row.place === place), ...rows.filter((row) => row.place !== place)];
	for (const row of near.slice(0, 12)) {
		const held = await ctx.get(ConversationChoice, {
			session: row.session as SessionId,
			conversation: row.main as ConversationKey,
		});
		try {
			const model = await until(held.model, () => true, ctx);
			if (model !== null) return model;
		} finally {
			held.release();
		}
	}
	return undefined;
}

const relay = (session: SessionId, args: Args, asServer: AsServer) =>
	asServer(async (root) =>
		(await root.get(SessionControl, { session })).send(
			{
				text: need(args.text, "text"),
				author: { kind: "plugin", plugin: voicePlugin.name, name: "Pi Voice (the owner, by voice)" },
				requestId: need(args.requestId, "requestId"),
				whenBusy: "steer",
			},
			root,
		),
	);

async function run(args: Args, ctx: C, asServer: AsServer, asProvider: InterfaceHolder<typeof ModelProvider>): Promise<unknown> {
	switch (args.op) {
		case "sessions":
			return { sessions: await sessions(ctx) };
		case "places":
			return { places: await places(ctx, SessionWorkspace.name) };
		case "gemini": {
			const recent = (await sessions(ctx)).slice(0, 12).map((row) => row.session);
			return geminiToken(args.setup, recent, ctx, asServer, asProvider);
		}
		case "read": {
			const session = need(args.session, "session");
			const row = (await sessions(ctx)).find((one) => one.session === session);
			return asServer(async (root) => {
				const control = await root.get(SessionControl, { session });
				const { state, answers } = await control.answer({ entries: 60 }, root);
				return {
					name: row?.name ?? "",
					state: state === "idle" && row?.status === "failed" ? "failed" : state,
					answers: answers.slice(-3).map(({ text, at }) => ({ text, at: Number(at) })),
				};
			});
		}
		case "send":
			await relay(need(args.session, "session"), args, asServer);
			return { sent: true };
		case "stop": {
			const session = need(args.session, "session");
			return asServer(async (root) => (await root.get(SessionControl, { session })).stop({}, root));
		}
		case "new": {
			need(args.text, "text");
			need(args.requestId, "requestId");
			const rows = await sessions(ctx);
			const workspace = args.place ?? (rows[0]?.place as WorkspaceId | undefined);
			const makeable = await places(ctx, SessionWorkspace.name);
			if (!makeable.some(({ place }) => place === workspace)) throw new Error("no session can be made in that place");
			const model = await recentModel(rows, need(workspace, "place"), ctx);
			const input = model === undefined ? {} : { model };
			const made = await asServer(async (root) => {
				const things = await root.get(Things, {});
				const by = { kind: "person", person: await things.owner({}, root) } as const;
				const name = need(args.name, "name");
				return makeWorkspace(
					things,
					SessionWorkspace,
					{ workspace: need(workspace, "place"), name, input, by },
					root,
				);
			});
			await relay(made.workspace as unknown as SessionId, args, asServer);
			return { session: made.workspace };
		}
	}
}

export default defineFacet((host) => {
	serveSelections(host, [Recent]);
	host.serve(VoiceUsage, (_params, _principal, _admitted, self) => ({ ready: self.derive([], () => true), read: () => readUsage() }), {
		admit: admitOwner,
	});
	contribute(host, voicePlugin.id("command"), (self) => {
		const runtime = self.registry(ServerRuntime);
		const things = self.get(Things, {});
		const asProvider = thingAs(self, ModelProvider);
		self.contribute(ServerCommands, {
			name: "voice",
			run: async (context, input) => {
				const wrong = checkValue(Args, input);
				if (wrong !== undefined) return { error: wrong };
				const args = input as Args;
				const limited = withAbortSignal(AbortSignal.timeout(WAIT_MS), context);
				const principal: PiRoamPrincipal = { kind: "person", person: await things.owner({}, limited), name: "" };
				const { host: root } = runtime.value;
				try {
					const value = await root.root((ctx) => run(args, ctx, (fn) => root.root(fn, limited), asProvider), limited, { principal });
					return value as JsonValue;
				} catch (error) {
					return { error: error instanceof Error ? error.message : String(error) };
				}
			},
		});
	});
});
