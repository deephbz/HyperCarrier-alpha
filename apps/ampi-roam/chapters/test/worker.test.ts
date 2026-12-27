// The session worker checkpoints one validated window, never starts another, and retains admission across a crash.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
	BACKGROUND_CONTEXT as ctx, createHost, defineFacet, openStore, type PiRoamPrincipal, type Reference, Server, sessionOf, sqliteBackend, until, withTicks,
} from "@earendil-works/pi-roam/v1";
import { callerKey, openNodeSqliteDatabase, SessionAccess } from "@earendil-works/pi-roam/v1/server";
import { AgentConversation, AgentKind, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import type { ConversationView } from "@earendil-works/pi-roam/v1/worker";
import { ids, owner, ROOT_CONVERSATION, TEST_MODEL_PROVIDER, testModelProvider, testServer, thingsStore } from "@earendil-works/pi-roam/v1/testing";
import { ampiPlugin } from "../../plugin.ts";
import { fingerprint } from "../construct.ts";
import { type BuildInput, ChapterBuild, ChapterReader, type Preview } from "../contract.ts";
import type { Source } from "../source.ts";
import { ChapterStore, installChapterStore } from "../store.ts";
import { compatible, loaderReason, oneWindow, permittedProvider } from "../worker.ts";
import { offered } from "./offered.ts";

const conversation = ids.conversation("2");
const items = Array.from({ length: 7 }, (_, i) => ({
	id: String(i + 1), t: null, text: `Request ${i}`.padEnd(44000, "x"), kind: "user" as const, owner: true,
}));
const loaded: Source = {
	source: { session: "session/2", selector: "test", items, fingerprint: fingerprint(items),
		entries: items.map(({ id }) => ({ id, at: "", tokens: 8, cost: 0 })) },
	origins: Object.fromEntries(items.map(({ id }) => [id, id === "1" ? "1" : "2"])),
	through: 7, unpricedIds: new Set(["1"]),
};
const input: BuildInput = { provider: "test", model: "faux-1", revision: 0, fingerprint: loaded.source.fingerprint,
	through: loaded.through, requestId: "A", rebuild: false };
function answer(id: string) {
	const claim = { text: "Request", cites: [{ id, quote: "Request" }] };
	return { model: "test/faux-1", text: JSON.stringify({ goal: claim, now: claim, points: [],
		chapters: [{ firstId: id, label: "Requests", closed: true, summary: { scope: claim, bullets: [] } }] }) };
}

test("continuation rejects stale text, selector or inherited citation origin; appends preserve the prefix", async () => {
	const first = await oneWindow(loaded, input, undefined, async () => answer("1"));
	assert.deepEqual(first.origins, { 1: "1" });
	assert.ok(compatible(first, loaded));
	assert.ok(!compatible(first, { ...loaded, origins: { 1: "2" } }));
	const changed = structuredClone(loaded);
	changed.source.items[0]!.text = "Changed owner request";
	assert.ok(!compatible(first, changed));
	assert.ok(!compatible(first, { ...loaded, source: { ...loaded.source, selector: "new-selector" } }));
	const appended = structuredClone(loaded);
	appended.source.items.push({ ...items[0]!, id: "8" });
	appended.source.fingerprint = fingerprint(appended.source.items);
	assert.ok(compatible(first, appended));
});

async function open(path: string, run: (store: Reference<typeof ChapterStore>) => Promise<void>) {
	const store = await openStore(sqliteBackend(await openNodeSqliteDatabase(path)), ctx);
	const host = createHost<PiRoamPrincipal>({ address: Server(), principal: { kind: "server" }, principalKey: callerKey,
		store, onError: error => assert.fail(error.kind) });
	try {
		await host.load([{ name: ampiPlugin.name, facet: defineFacet(installChapterStore) }], ctx);
		await run(await host.get(ChapterStore, {}, ctx));
	} finally { await host.close(ctx); await store.close(ctx); }
}

test("a crash cannot reissue the paid request; failure keeps the previous checkpoint and its citations", async t => {
	const dir = await mkdtemp(join(tmpdir(), "ampi-chapter-"));
	t.after(() => rm(dir, { recursive: true, force: true }));
	const path = join(dir, "worker.db");
	const first = { conversation, input };
	const next = { conversation, input: { ...input, revision: 1, requestId: "B", rebuild: true } };
	const built = await oneWindow(loaded, input, undefined, async () => answer("1"));
	const result = { revision: 1, status: "partial" as const };
	await open(path, async store => {
		assert.equal(await store.claim(first, ctx), null);
		assert.equal((await store.claim(next, ctx))?.status, "busy");
		await store.finish({ conversation, requestId: "A", result, built }, ctx);
		assert.equal((await store.claim({ conversation, input: { ...input, requestId: "stale" } }, ctx))?.status, "stale");
		assert.equal(await store.claim(next, ctx), null);
		await assert.rejects(store.finish({ conversation, requestId: "A", result, built }, ctx));
		assert.equal(store.running.value[conversation], "B");
	});
	await open(path, async store => {
		assert.deepEqual(await store.replay(first, ctx), result);
		assert.deepEqual(Object.keys(store.running.value), []);
		assert.deepEqual(await store.claim(next, ctx), { status: "uncertain", revision: 2 });
		await assert.rejects(store.claim({ conversation, input: { ...next.input, provider: "other" } }, ctx));
		const retry = { conversation, input: { ...next.input, requestId: "C", revision: 2 } };
		assert.equal(await store.claim(retry, ctx), null);
		await store.finish({ conversation, requestId: "C", result: { revision: 3, status: "failed" }, built: null }, ctx);
		const head = (await store.latest.one.page({ conversation }, 1, ctx)).items[0];
		assert.deepEqual(head, { ...built, requestId: "C", revision: 3, status: "failed" });
		const other = ids.conversation("3");
		assert.equal(await store.replay({ conversation: other, input }, ctx), null);
		assert.deepEqual((await store.latest.one.page({ conversation: other }, 1, ctx)).items, []);
	});
});

test("only the loader's tagged limit explains a refusal, and never by its message", () => {
	const limit = Object.assign(new Error("Arc history exceeds 200,000 entries: private text"), { code: "history-too-large" });
	assert.deepEqual(loaderReason(limit), { unavailable: "history-too-large" });
	for (const other of [new Error("history-too-large"), { code: "other" }, null, "history-too-large"])
		assert.equal(loaderReason(other), null);
});

test("only native DeepSeek and the test provider are eligible, never Radius or compatible gateways", () => {
	assert.ok(permittedProvider("pi.providers.deepseek"));
	for (const kind of ["pi.providers.radius", "pi.radius.models", "pi.providers.compatible", "custom.deepseek"])
		assert.ok(!permittedProvider(kind));
});

test("an owner-funded partial window survives a cold server and requires a separate Continue", async t => {
	let server = await testServer({ plugins: [import.meta.dirname + "/../..", TEST_MODEL_PROVIDER] }, ctx);
	t.after(() => server.close(ctx));
	const by = await owner(server, ctx);
	const things = await thingsStore(server.host, ctx);
	const workspace = things.pi;
	const provider = await testModelProvider(server, { workspace, by, script: ["Recorded."] }, ctx);
	const model = { provider, model: ids.model("faux-1"), thinking: "off" } as const;
	const session = sessionOf(await things.makeWorkspace({ kind: SessionWorkspace.name, workspace, name: "History",
		by: { kind: "person", person: by.person }, input: { model, location: null } }, ctx));
	const address = { session, conversation: ROOT_CONVERSATION };
	const press = ({ provider, model, through, fingerprint, revision }: Preview, requestId: string) =>
		({ ...address, provider, model, through, fingerprint, revision, requestId, rebuild: false });
	const command = await server.host.root(async root => {
		const feed = withTicks(await root.get(AgentConversation, address), "read", "send")!;
		for (let index = 0; index < 6; index++) {
			await feed.submit({ parts: [`Request ${index}`.padEnd(44000, "x")], requestId: `seed${index}`, whenBusy: "followUp" }, root);
			await until(feed.view, view => ((view as ConversationView | null)?.entries.filter(e => e.kind === "pi.assistant").length ?? 0) > index, root);
		}
		const messages = (feed.view.value as ConversationView).entries.filter(e => e.model?.[0]?.role === "user");
		const script = [answer(String(messages[0]!.id)).text];
		const selected = await testModelProvider(server, { workspace, by, script, name: "Chapter model" }, root);
		const access = await root.get(SessionAccess, { session, callerKey: callerKey(by) });
		const agent = await root.get(AgentKind.contract, { workspace: session, thing: access.answer.value!.agentThing });
		await withTicks(agent, "configure")!.setModel({ conversation: address.conversation, model: { ...model, provider: selected } }, root);
		await until(feed.view, v => ((v as ConversationView | null)?.docs["pi.agent"]?.model as { provider?: string })?.provider === selected, root);
		const build = await root.get(ChapterBuild, {});
		const preview = offered(await build.preview(address, root));
		assert.equal(preview.count, 12);
		const request = press(preview, "original");
		assert.deepEqual(await build.build(request, root), { status: "partial", revision: 1 });
		return request;
	}, ctx, { principal: by });
	server = await server.restart(ctx);
	await server.host.root(async root => {
		const reader = withTicks(await root.get(ChapterReader, address), "read")!;
		const saved = reader.snapshot.value;
		assert.equal(saved?.status, "partial");
		assert.equal(saved.receipt?.asOfCount, 10);
		const build = await root.get(ChapterBuild, {});
		assert.deepEqual(await build.build(command, root), { status: "partial", revision: 1 });
		const preview = offered(await build.preview(address, root));
		assert.equal(preview.through, command.through);
		assert.equal(preview.revision, 1);
		// The scripted provider repeats its closed first chapter. This is not a valid second window.
		assert.deepEqual(await build.build(press(preview, "continue"), root), { status: "failed", revision: 2 });
		const after = await until(reader.snapshot, value => value?.status === "failed", root);
		assert.deepEqual(after?.receipt, saved.receipt);
		// Refusals name a category only. Each reaches the owner instead of a generic failure.
		const unknown = { ...address, conversation: ids.conversation("99") };
		assert.deepEqual(await build.preview(unknown, root), { unavailable: "no-access" });
		assert.deepEqual(await build.preview({ ...address, session: ids.session("elsewhere") }, root), { unavailable: "no-access" });
		const access = await root.get(SessionAccess, { session, callerKey: callerKey(by) });
		const agent = await root.get(AgentKind.contract, { workspace: session, thing: access.answer.value!.agentThing });
		await withTicks(agent, "configure")!.setModel({ conversation: address.conversation, model: null }, root);
		await withTicks(agent, "configure")!.setModel({ model: null }, root);
		// Clearing the choice leaves Durable's agent model as it was, so nothing on the page observes the worker
		// applying it. Ask again, boundedly, until the worker's settings registry has the cleared choice.
		let answer = await build.preview(address, root);
		for (let tries = 0; tries < 100 && !(answer && "unavailable" in answer); tries++) {
			await new Promise(resolve => setTimeout(resolve, 20));
			answer = await build.preview(address, root);
		}
		assert.deepEqual(answer, { unavailable: "no-model" });
	}, ctx, { principal: by });
	assert.deepEqual(server.errors, []);
});
