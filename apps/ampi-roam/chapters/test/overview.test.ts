// The Overview's Needs-you counts come from saved receipts on running workers only. Scripted provider, no real calls.
import assert from "node:assert/strict";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as ctx, isChordError, sessionOf, until, withTicks } from "@earendil-works/pi-roam/v1";
import { callerKey, SessionAccess, WorkerRunners } from "@earendil-works/pi-roam/v1/server";
import { AgentConversation, AgentKind, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	ids, owner, person, ROOT_CONVERSATION, TEST_MODEL_PROVIDER, testModelProvider, testServer, thingsStore,
} from "@earendil-works/pi-roam/v1/testing";
import type { ConversationView } from "@earendil-works/pi-roam/v1/worker";
import { ChapterBuild, ChapterOverview, type ChapterSnapshot } from "../contract.ts";
import { OverviewStore } from "../server.ts";
import { needsHead } from "../worker.ts";
import { offered } from "./offered.ts";

test("a head counts only Needs-you points, dates the oldest, and is stale only after newer entries", () => {
	const point = (needsYou: boolean, firstAt: string) => ({ needsYou, firstAt }) as never;
	const snapshot = {
		revision: 1, origins: {}, unpriced: [], status: "done", count: 2, through: 9, requestId: "r",
		receipt: { builtAt: "2026-02-01T00:00:00Z", points: [point(true, "2026-01-03"), point(false, "2026-01-01"), point(true, "2026-01-02")] },
	} as unknown as ChapterSnapshot;
	const conversation = ids.conversation("1");
	assert.deepEqual(needsHead(conversation, snapshot, 9),
		{ conversation, needs: 2, oldestAt: "2026-01-02", builtAt: "2026-02-01T00:00:00Z", through: 9, revision: 1, stale: false });
	assert.equal(needsHead(conversation, snapshot, 10)?.stale, true);
	assert.equal(needsHead(conversation, { ...snapshot, receipt: undefined }, 9), undefined);
});

test("a Build saves its head on the server, so a stopped session still counts without its worker starting", async t => {
	const server = await testServer({ plugins: [import.meta.dirname + "/../..", TEST_MODEL_PROVIDER] }, ctx);
	t.after(() => server.close(ctx));
	const by = await owner(server, ctx);
	const guest = await person(server, { name: "Outsider" }, ctx);
	const things = await thingsStore(server.host, ctx);
	const workspace = things.pi;
	const seed = await testModelProvider(server, { workspace, by, script: ["Recorded."] }, ctx);
	const model = { provider: seed, model: ids.model("faux-1"), thinking: "off" } as const;
	const make = async (name: string) => sessionOf(await things.makeWorkspace({ kind: SessionWorkspace.name, workspace, name,
		by: { kind: "person", person: by.person }, input: { model, location: null } }, ctx));
	const session = await make("Built");
	const idle = await make("Never opened");
	const address = { session, conversation: ROOT_CONVERSATION };
	const overview = () => server.host.root(async root => (await root.get(ChapterOverview, {})).needs({}, root), ctx, { principal: by });

	await server.host.root(async root => {
		const feed = withTicks(await root.get(AgentConversation, address), "read", "send")!;
		const quote = "Choose the port for the release.";
		await feed.submit({ parts: [quote], requestId: "seed", whenBusy: "followUp" }, root);
		const view = await until(feed.view, v => (v as ConversationView | null)?.entries.some(e => e.kind === "pi.assistant") === true, root) as ConversationView;
		const id = String(view.entries.find(e => e.model?.[0]?.role === "user")!.id);
		const claim = { text: quote, cites: [{ id, quote }] };
		const ask = { ...claim, kind: "request", state: "open", by: "owner", waits: "owner", title: "Choose port" };
		const reply = JSON.stringify({ goal: claim, now: claim, points: [ask],
			chapters: [{ firstId: id, label: "Release", closed: false, summary: { scope: claim, bullets: [] } }] });
		const selected = await testModelProvider(server, { workspace, by, name: "Chapter model", script: [reply] }, root);
		const access = await root.get(SessionAccess, { session, callerKey: callerKey(by) });
		const agent = await root.get(AgentKind.contract, { workspace: session, thing: access.answer.value!.agentThing });
		await withTicks(agent, "configure")!.setModel({ conversation: address.conversation, model: { ...model, provider: selected } }, root);
		await until(feed.view, v => ((v as ConversationView | null)?.docs["pi.agent"]?.model as { provider?: string })?.provider === selected, root);
		const build = await root.get(ChapterBuild, {});
		const { provider, model: chosen, through, fingerprint, revision } = offered(await build.preview(address, root));
		const result = await build.build({ ...address, provider, model: chosen, through, fingerprint, revision, requestId: "press", rebuild: false }, root);
		assert.equal(result.status, "done");
	}, ctx, { principal: by });

	// The Build itself wrote the server's copy, before any Overview read could heal it.
	const written = await server.host.root(async root => (await (await root.get(OverviewStore, {})).recent.all.page({}, 10, root)).items, ctx);
	assert.deepEqual(written.map(head => [head.session, head.conversation, head.needs]), [[session, ROOT_CONVERSATION, 1]]);
	assert.equal((await server.workers(ctx))[idle], undefined, "the idle session never ran a worker");
	const first = await overview();
	assert.equal(first.sessions.length, 1);
	const [row] = first.sessions;
	assert.equal(row?.session, session);
	assert.equal(row?.conversation, ROOT_CONVERSATION);
	assert.equal(row?.needs, 1);
	assert.equal(row?.stale, false);
	assert.ok(row?.oldestAt && row.builtAt);
	// The idle session has no saved head: it contributes nothing and is never asked.
	assert.deepEqual({ checked: first.checked, notRunning: first.notRunning, unanswered: first.unanswered, truncated: first.truncated },
		{ checked: 1, notRunning: 0, unanswered: 0, truncated: false });
	assert.equal((await server.workers(ctx))[idle], undefined, "reading the Overview must not start a worker");

	// A later message leaves the saved Arc in place and marks it out of date.
	await server.host.root(async root => {
		const feed = withTicks(await root.get(AgentConversation, address), "read", "send")!;
		await feed.submit({ parts: ["Later note"], requestId: "later", whenBusy: "followUp" }, root);
		await until(feed.view, v => ((v as ConversationView | null)?.entries.filter(e => e.kind === "pi.assistant").length ?? 0) > 1, root);
	}, ctx, { principal: by });
	assert.equal((await overview()).sessions[0]?.stale, true);

	// A stopped worker's saved head still counts from the server's copy; nobody checked staleness.
	const runner = (await server.host.registry(WorkerRunners, ctx)).value!;
	await runner.stop(session);
	const stopped = await overview();
	assert.equal(stopped.sessions.length, 1);
	assert.deepEqual(stopped.sessions[0], { ...row, stale: null });
	assert.deepEqual({ checked: stopped.checked, notRunning: stopped.notRunning }, { checked: 0, notRunning: 1 });
	assert.notEqual((await server.workers(ctx))[session]?.status, "running", "reading the Overview must not start a worker");

	// A late write of an older Build never replaces the newer head.
	await server.host.root(async root => {
		const saved = await root.get(OverviewStore, {});
		const { stale: _, ...head } = row!;
		assert.equal(await saved.put({ ...head, revision: head.revision - 1, needs: 9 }, root), false);
	}, ctx);
	assert.equal((await overview()).sessions[0]?.needs, 1);

	await assert.rejects(server.host.root(async root => (await root.get(ChapterOverview, {})).needs({}, root), ctx, { principal: guest }),
		error => isChordError(error, "forbidden"));
	assert.deepEqual(server.errors, []);
});
