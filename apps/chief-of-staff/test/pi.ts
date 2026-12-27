// A real Pi Roam server in a temporary folder, with the plugin as installed, a session and a test model.
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
	type Ctx,
	BACKGROUND_CONTEXT as context,
	type PiRoamPrincipal,
	type SessionId,
	sessionOf,
	until,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { callerKey, makeWorkspace, SessionAccess, Things } from "@earendil-works/pi-roam/v1/server";
import { AgentConversation, AgentKind, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	ids,
	owner as machineOwner,
	type PagePerson,
	TEST_MODEL_PROVIDER,
	type TestServer,
	testModelProvider,
	testServer,
} from "@earendil-works/pi-roam/v1/testing";
import type { EntryRecord } from "@earendil-works/pi-roam/v1/web";
import type { Settings } from "../config.ts";

const BELL = resolve(import.meta.dirname, "..");

let t: TestServer;
let folder: string;
let owner: PagePerson;
let session: SessionId;

export async function start(script: string[]) {
	folder = await mkdtemp(join(tmpdir(), "hc-cos-"));
	t = await testServer({ plugins: [BELL, TEST_MODEL_PROVIDER] }, context);
	owner = await machineOwner(t, context);
	const by = { kind: "person", person: owner.person } as const;
	const home = await t.host.root(async (ctx) => {
		const things = await ctx.get(Things, {});
		const input = { folder: ids.folder(folder) };
		return (
			await makeWorkspace(things, Project, { workspace: await things.pi({}, ctx), name: "Home", input, by }, ctx)
		).workspace;
	}, context);
	const provider = await testModelProvider(t, { workspace: home, by: owner, script }, context);
	const model = { provider, model: ids.model("faux-1"), thinking: "off" } as const;
	session = await t.host.root(async (ctx) => {
		const input = { model };
		const made = await makeWorkspace(
			await ctx.get(Things, {}),
			SessionWorkspace,
			{ workspace: home, name: "CoS", input, by },
			ctx,
		);
		return sessionOf(made.workspace);
	}, context);
}

export const configure = (settings: Partial<Settings>) =>
	writeFile(join(t.dataDir, "hc.cos.json"), JSON.stringify({ session, ...settings }), { mode: 0o600 });
export const restart = async () => {
	t = await t.restart(context);
};
export const errors = () => t.errors;
export async function stop() {
	await t?.close(context);
	await rm(folder, { recursive: true, force: true });
}

/** The session's entries, oldest first, as text. */
export async function entries(): Promise<{ kind: string; text: string }[]> {
	return (await t.client(owner, context)).root(async (ctx: Ctx<PiRoamPrincipal>) => {
		const things = await ctx.get(AgentKind.contract, {
			workspace: session as never,
			thing: (await agentThing()) as never,
		});
		const main = await until(things.main!, (value) => value !== undefined && value !== null, ctx);
		const feed = await ctx.get(AgentConversation, { session, conversation: main! });
		const { items } = await withTicks(feed, "read")!.entries({ limit: 100, order: "ascending" }, ctx);
		return (items as EntryRecord[]).map((entry) => ({ kind: entry.kind, text: JSON.stringify(entry.model ?? "") }));
	}, context);
}
async function agentThing() {
	return t.host.root(async (ctx) => {
		const access = await ctx.get(SessionAccess, { session, callerKey: callerKey(owner) });
		return (await until(access.answer, (value) => value !== undefined && value !== null, ctx))!.agentThing;
	}, context);
}
export const inputs = async (word: string) =>
	(await entries()).filter(({ kind, text }) => kind !== "pi.assistant" && text.includes(word));

export async function eventually<T>(read: () => T | Promise<T>, done: (value: T) => boolean, ms = 40_000): Promise<T> {
	const end = Date.now() + ms;
	for (;;) {
		const value = await read();
		if (done(value)) return value;
		if (Date.now() > end) assert.fail(`not in ${ms} ms: ${JSON.stringify(value)}`);
		await new Promise((wait) => setTimeout(wait, 50));
	}
}
export const pause = (ms: number) => new Promise((wait) => setTimeout(wait, ms));
