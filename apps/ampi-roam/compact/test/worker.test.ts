// No provider credentials or live sessions: the test server's only model returns a fixed script.
import assert from "node:assert/strict";
import test from "node:test";
import {
	BACKGROUND_CONTEXT as ctx,
	isChordError,
	type PiRoamPrincipal,
	sessionOf,
	until,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import type { ModelId } from "@earendil-works/pi-roam/v1/providers";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import {
	AgentConversation,
	AgentKind,
	type AgentThingId,
	SessionWorkspace,
} from "@earendil-works/pi-roam/v1/sessions";
import {
	ids,
	owner,
	person,
	ROOT_CONVERSATION,
	TEST_MODEL_PROVIDER,
	testModelProvider,
	testServer,
	thingsStore,
} from "@earendil-works/pi-roam/v1/testing";
import {
	type ConversationView,
	type EntryRecord,
	fauxAssistantMessage,
	type Message,
} from "@earendil-works/pi-roam/v1/worker";
import { CompactStatus } from "../contract.ts";
import { committed, committedReads, policy } from "../worker.ts";

test("native model overrides are field-specific, including a conversation veto and explicit zero", () => {
	const model = { provider: "test", modelId: "a/b" };
	const run = { reserveTokens: 300, modelOverrides: { "test/a/b": { enabled: true, reserveTokens: 200 } } };
	const local = { enabled: false, reserveTokens: 100, backgroundTokens: 0, keepRecentTokens: 12 };
	assert.deepEqual(policy(run, { model, compaction: local }), {
		enabled: false,
		reserveTokens: 200,
		backgroundTokens: 0,
		keepRecentTokens: 12,
	});
	assert.equal(policy(run, { model: { ...model, provider: "other" }, compaction: local }).reserveTokens, 100);
	assert.equal(
		policy(run, { model, compaction: { ...local, modelOverrides: { "test/a/b": { enabled: true } } } })
			.enabled,
		true,
	);
	assert.deepEqual(policy(run, {}), {});
});

test("only assistant usage that includes the active summary counts; no original text crosses the boundary", () => {
	const summary: Message = { role: "user", content: "summary", timestamp: 1 };
	const before = fauxAssistantMessage("old");
	before.usage.totalTokens = 90000;
	const after = fauxAssistantMessage("new");
	after.usage.totalTokens = 123;
	const extra: Message = {
		role: "user",
		content: [{ type: "image", mimeType: "image/png", data: "synthetic" }],
		timestamp: 2,
	};
	const entry = (id: number) => ({ id: ids.entry(id) }) as EntryRecord;
	const head = {
		...entry(7),
		head: ids.entry(5),
		kind: "pi.compaction",
		data: { reason: "overflow", secret: "never display" },
	};
	assert.deepEqual(
		committed({
			head,
			entries: [head, entry(5)],
			contributions: [[summary], [before]],
			messages: [summary, before],
		}),
		{
			last: { entry: 7, firstKept: 5, reason: "overflow" },
			through: 7,
			estimated: 3,
		},
	);
	assert.equal(
		committed({
			head,
			entries: [head, entry(5), entry(8), entry(11)],
			contributions: [[summary], [before], [after], [extra]],
			messages: [summary, before, after, extra],
		}).estimated,
		123 + Math.ceil(4800 / 3.5),
	);
});

test("a live reader sees the installed marker and model window, never a queued summary or the transcript", async (t) => {
	const plugin = import.meta.dirname + "/../..";
	const server = await testServer({ plugins: [plugin, TEST_MODEL_PROVIDER] }, ctx);
	t.after(() => server.close(ctx));
	const admin = await owner(server, ctx);
	const guest = await person(server, { name: "Reader" }, ctx);
	const session = await server.host.root(async (root) => {
		const things = await root.get(Things, {});
		const workspace = await things.pi({}, root);
		const provider = await testModelProvider(
			server,
			{ workspace, by: admin, script: ["Synthetic answer", "Private summary"] },
			root,
		);
		const made = await makeWorkspace(
			things,
			SessionWorkspace,
			{
				workspace,
				name: "Compact",
				by: { kind: "person", person: admin.person },
				input: { model: { provider, model: "faux-1" as ModelId, thinking: "off" }, location: null },
			},
			root,
		);
		return sessionOf(made.workspace);
	}, ctx);
	const address = { session, conversation: ROOT_CONVERSATION };
	const open = (principal: PiRoamPrincipal) =>
		server.host.root(
			async (root) => {
				await root.get(CompactStatus, address);
			},
			ctx,
			{ principal },
		);
	const denied = (e: unknown) => isChordError(e, "forbidden");
	await assert.rejects(open(guest), denied);
	await assert.rejects(open({ kind: "worker", session }), denied);
	const people = await thingsStore(server.host, ctx);
	const thing = (await people.placesIn(session, ctx)).find((p) => p.kind === AgentKind.name)!
		.thing as AgentThingId;
	await server.host.root(
		async (root) => {
			const agent = await root.get(AgentKind.contract, { workspace: session, thing });
			await withTicks(agent, "configure")!.setCompaction(
				{
					conversation: address.conversation,
					compaction: { enabled: false, keepRecentTokens: 1, backgroundTokens: 0 },
				},
				root,
			);
			const feed = await root.get(AgentConversation, address);
			const view = withTicks(feed, "read")!.view;
			await withTicks(feed, "send")!.submit(
				{ parts: ["Synthetic input"], whenBusy: "followUp", requestId: "synthetic" },
				root,
			);
			const before = (await until(
				view,
				(v) => (v as ConversationView | null)?.entries.some((e) => e.kind === "pi.assistant") === true,
				root,
			)) as ConversationView;
			const read = withTicks(await root.get(CompactStatus, address), "read")!;
			const status = await read.snapshot({}, root);
			assert.equal(status.model, "faux-1");
			assert.equal(status.window, 128000);
			assert.equal(status.enabled, false);
			assert.equal(status.backgroundTokens, 0);
			assert.equal(status.through, before.entries.at(-1)!.id);
			assert.ok(status.estimated! > 0);
			assert.equal(status.last, undefined);
			assert.deepEqual(await read.snapshot({}, root), status);
			await withTicks(feed, "configure")!.compact({}, root);
			const updated = (await until(
				view,
				(v) => (v as ConversationView | null)?.entries.some((e) => e.kind === "pi.compaction") === true,
				root,
			)) as ConversationView;
			const marker = updated.entries.find((e) => e.kind === "pi.compaction")!;
			const result = await read.snapshot({}, root);
			assert.deepEqual(result.last, { entry: marker.id, firstKept: marker.head, reason: "manual" });
			assert.equal(result.through, marker.id);
			assert.doesNotMatch(JSON.stringify(result), /Synthetic|Private/);
		},
		ctx,
		{ principal: admin },
	);
	await people.setOwner({ person: guest.person, owner: true }, ctx);
	await server.host.root(
		async (root) => {
			const ref = await root.get(CompactStatus, address);
			assert.equal((await withTicks(ref, "read")!.snapshot({}, root)).last?.reason, "manual");
			await people.setOwner({ person: guest.person, owner: false }, ctx);
			await until(ref.state, (state) => state.kind === "failed", root);
		},
		ctx,
		{ principal: guest },
	);
	await assert.rejects(open(guest), denied);
});

test("two viewers share one 2,500-entry estimate; unrelated tails are isolated and work is bounded", async () => {
	const facts = committedReads();
	const tail = 2500;
	const messages = Array.from(
		{ length: tail },
		(): Message => ({ role: "user", content: "abcdefg", timestamp: 0 }),
	);
	const entries = messages.map((_, i) => ({ id: ids.entry(i + 1) }) as EntryRecord);
	let loads = 0;
	const load = async () => {
		loads++;
		return { entries, messages, contributions: messages.map((m) => [m]), head: undefined };
	};
	const first = facts(1, tail, load, ctx);
	const second = facts(1, tail, load, ctx);
	const fork = facts(2, tail, load, ctx);
	const overflow = facts(3, tail, load, ctx);
	const expected = { through: tail, estimated: tail * 2 };
	assert.deepEqual(await Promise.all([first, second, fork, overflow]), [
		expected,
		expected,
		expected,
		undefined,
	]);
	assert.deepEqual(await facts(1, tail, load, ctx), expected);
	assert.equal(loads, 2);
	assert.equal(await facts(1, tail + 1, load, ctx), undefined);
	assert.equal(loads, 3);
});
