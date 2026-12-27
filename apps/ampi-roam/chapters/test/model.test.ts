// Scripted only. Exercise the real Durable scheduler, stored task records and native provider transport.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
	BACKGROUND_CONTEXT as ctx,
	withAbortSignal,
	sessionOf,
	until,
	uuidv7,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import {
	AgentConversation,
	AgentKind,
	type AgentThingId,
	SessionWorkspace,
} from "@earendil-works/pi-roam/v1/sessions";
import {
	ROOT_CONVERSATION,
	ids,
	owner,
	TEST_MODEL_PROVIDER,
	testModelProvider,
	testServer,
	thingsStore,
} from "@earendil-works/pi-roam/v1/testing";
import {
	type ConversationView,
	createModels,
	createRegistry,
	fauxAssistantMessage,
	fauxProvider,
	fauxToolCall,
	Harness,
	MemoryStorage,
} from "@earendil-works/pi-roam/v1/worker";
import { ChapterBuild, ChapterReader } from "../contract.ts";

import { answerOf, checkPayload, createChapterModel } from "../model.ts";
import type { ModelInput } from "../types.ts";
import { offered } from "./offered.ts";

const expected = { provider: "faux", model: "faux-1", conversation: ROOT_CONVERSATION };
const input: ModelInput = {
	system: "Synthetic private instruction",
	prompt: "Synthetic selected prose",
	model: "faux/faux-1",
	resolved: true,
	timeoutMs: 5000,
	maxOutputTokens: 1000,
};
async function fixture() {
	const storage = new MemoryStorage();
	const registry = createRegistry();
	const models = createModels();
	const faux = fauxProvider({ provider: "faux", api: "faux", models: [{ id: expected.model }] });
	models.setProvider(faux.provider);
	const { extension, call } = createChapterModel();
	registry.install(extension);
	const reports: unknown[] = [];
	const durable = await Harness.open(
		storage,
		{ registry, models, onReport: (report) => reports.push(report) },
		ctx,
	);
	const handle = await durable.root(ctx, {
		agent: { model: { provider: expected.provider, modelId: expected.model } },
	});
	const run = (context = ctx, valid = () => true) => call(durable, handle, expected, input, valid, context);
	return { storage, handle, durable, faux, run, reports, call };
}

test("single isolated task; no hidden transcript, diagnostics, provider errors, tool calls or retries", async (t) => {
	const { storage, handle, durable, faux, run, reports, call } = await fixture();
	t.after(() => durable.close(ctx));
	let calls = 0;
	let request: unknown;
	faux.setResponses([
		(context, options) => {
			calls++;
			request = {
				messages: context.messages,
				cache: options?.cacheRetention,
				retries: options?.maxRetries,
				session: options?.sessionId,
			};
			return fauxAssistantMessage("Synthetic answer");
		},
		() => {
			calls++;
			throw new Error("Synthetic diagnostic");
		},
		() => {
			calls++;
			return fauxAssistantMessage([fauxToolCall("blocked", { data: "Synthetic payload" })], {
				stopReason: "toolUse",
			});
		},
	]);
	await assert.rejects(
		run(ctx, () => false),
		{ code: "unavailable" },
	);
	await assert.rejects(
		call(
			durable,
			handle,
			{ ...expected, model: "other" },
			{ ...input, model: "faux/other" },
			() => true,
			ctx,
		),
		{ code: "unavailable" },
	);
	assert.equal(calls, 0);
	const answer = await run();
	assert.equal(answer.text, "Synthetic answer");
	assert.equal(answer.model, input.model);
	assert.ok(answer.usage && answer.usage.input > 0 && answer.usage.output > 0);
	assert.equal(answer.usage.cost, null);
	assert.deepEqual(request, {
		messages: [
			{ role: "system", content: input.system, timestamp: 0 },
			{ role: "user", content: input.prompt, timestamp: 0 },
		],
		cache: "none",
		retries: 0,
		session: undefined,
	});
	await assert.rejects(run(), { code: "uncertain", message: "Arc: no verified model answer" });
	await assert.rejects(run(), { code: "uncertain" });
	assert.equal(calls, 3);
	const tasks = (await storage.scanTasks({}, 100, undefined, ctx)).items;
	assert.ok(tasks.length > 0);
	assert.ok(tasks.every((task) => task.background && task.abandonOnRestart));
	assert.doesNotMatch(JSON.stringify(tasks), /Synthetic|faux-1|blocked/);
	assert.deepEqual((await handle.entries({}, 100, undefined, ctx)).items, []);
	assert.deepEqual(reports, []);
});

test("revocation aborts the active provider request and suppresses a late answer", async (t) => {
	const { durable, faux, run } = await fixture();
	t.after(() => durable.close(ctx));
	const started = Promise.withResolvers<void>();
	const cancelled = Promise.withResolvers<void>();
	const controller = new AbortController();
	faux.setResponses([
		async (_context, options) => {
			options!.signal!.addEventListener("abort", () => cancelled.resolve(), { once: true });
			started.resolve();
			await cancelled.promise;
			return fauxAssistantMessage("Late answer");
		},
	]);
	const result = run(withAbortSignal(controller.signal, ctx), () => !controller.signal.aborted);
	await started.promise;
	controller.abort();
	await assert.rejects(result, { code: "uncertain" });
	await cancelled.promise;
});

test("the native DeepSeek adapter must not substitute an API, model, engine, fallbacks or tools", () => {
	const sent = { provider: "deepseek", id: "deepseek-flash", api: "openai-completions" };
	const payload = { model: sent.id, messages: [] };
	checkPayload(payload, sent, sent.id);
	for (const override of [{ provider: "radius" }, { api: "other" }, { id: "other" }])
		assert.throws(() => checkPayload(payload, { ...sent, ...override }, sent.id));
	for (const override of [{ fallbacks: ["other"] }, { tools: [{}] }, { model: "other" }])
		assert.throws(() => checkPayload({ ...payload, ...override }, sent, sent.id));
	const message = {
		...fauxAssistantMessage("Only text"),
		provider: "deepseek",
		api: sent.api,
		model: sent.id,
	};
	const pin = { ...expected, provider: "provider-thing", model: sent.id };
	assert.equal(answerOf(message, "deepseek", pin)?.model, "provider-thing/deepseek-flash");
	for (const override of [{ responseModel: "other" }, { provider: "radius" }, { model: "other" }])
		assert.equal(answerOf({ ...message, ...override }, "deepseek", pin), undefined);
});

// Real Chord links and the stock workers. A different scripted provider supplies the original conversation;
// switching the selected provider must invalidate the preview even though the model id hasn't changed.
test("native worker rejects the old provider thing, builds once on the selected thing, leaves entries intact", async (t) => {
	const plugin = import.meta.dirname + "/../..";
	const server = await testServer({ plugins: [plugin, TEST_MODEL_PROVIDER] }, ctx);
	t.after(() => server.close(ctx));
	const by = await owner(server, ctx);
	const model = ids.model("faux-1");
	const { workspace, session } = await server.host.root(async (root) => {
		const things = await root.get(Things, {});
		const workspace = await things.pi({}, root);
		const provider = await testModelProvider(server, { workspace, by, script: ["Original answer"] }, root);
		const made = await makeWorkspace(
			things,
			SessionWorkspace,
			{
				workspace,
				name: "Window",
				by: { kind: "person", person: by.person },
				input: { model: { provider, model, thinking: "off" }, location: null },
			},
			root,
		);
		return { workspace, session: sessionOf(made.workspace) };
	}, ctx);
	const target = { session, conversation: ROOT_CONVERSATION };
	const things = await thingsStore(server.host, ctx);
	const thing = (await things.placesIn(session, ctx)).find((p) => p.kind === AgentKind.name)!
		.thing as AgentThingId;
	await server.host.root(
		async (root) => {
			const feed = await root.get(AgentConversation, target);
			const read = withTicks(feed, "read")!;
			await withTicks(feed, "send")!.submit(
				{ parts: ["Original input"], requestId: "seed", whenBusy: "followUp" },
				root,
			);
			const view = (await until(
				read.view,
				(v) => (v as ConversationView | null)?.entries.some((e) => e.kind === "pi.assistant") === true,
				root,
			)) as ConversationView;
			const entries = () => read.entries({ limit: 100 }, root);
			const before = await entries();
			const id = String(view.entries.find((e) => e.model?.[0]?.role === "user")!.id);
			const claim = { text: "Verified", cites: [{ id, quote: "Original input" }] };
			const answer = JSON.stringify({
				goal: claim,
				now: claim,
				chapters: [
					{ firstId: id, label: "Synthetic chapter", closed: false, summary: { scope: claim, bullets: [] } },
				],
				points: [],
			});
			const channel = await root.get(ChapterBuild, {});
			const old = offered(await channel.preview(target, root));
			const provider = await testModelProvider(
				server,
				{ workspace, by, name: "Selected", script: [answer, "Unexpected prior history"] },
				ctx,
			);
			const agent = await root.get(AgentKind.contract, { workspace: session, thing });
			await withTicks(agent, "configure")!.setModel(
				{ conversation: target.conversation, model: { provider, model, thinking: "off" } },
				root,
			);
			await until(
				read.view,
				(v) =>
					((v as ConversationView | null)?.docs["pi.agent"]?.model as { provider?: string })?.provider ===
					provider,
				root,
			);
			const request = (preview: typeof old) => ({
				...target,
				provider: preview.provider,
				model: preview.model,
				revision: preview.revision,
				through: preview.through,
				fingerprint: preview.fingerprint,
				rebuild: false,
				requestId: uuidv7(),
			});
			assert.equal((await channel.build(request(old), root)).status, "stale");
			const now = offered(await channel.preview(target, root));
			assert.equal(now.provider, provider);
			const command = request(now);
			const result = await channel.build(command, root);
			assert.equal(result.status, "done");
			assert.deepEqual(await channel.build(command, root), result);
			const status = withTicks(await root.get(ChapterReader, target), "read")!;
			const snapshot = await until(status.snapshot, (s) => s?.status === "done", root);
			assert.equal(snapshot?.receipt?.model, `${provider}/${model}`);
			assert.equal(snapshot?.receipt?.chapters[0]?.label, "Synthetic chapter");
			assert.equal(snapshot?.receipt?.builds.at(-1)?.calls, 1);
			assert.deepEqual(await entries(), before);
		},
		ctx,
		{ principal: by },
	);
});
