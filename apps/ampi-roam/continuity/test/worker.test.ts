// The compaction turn in a real Pi Roam worker, with this plugin and its built-in tools on a scripted model.
// Detects: a compaction request that differs from the live one before its last message, a tool that does not run, a
// restart that pays for the turn twice.
import assert from "node:assert/strict";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/pi-roam/v1";
import { TEST_MODEL_PROVIDER, testHarness, testServer } from "@earendil-works/pi-roam/v1/testing";
import {
	fauxAssistantMessage,
	fauxText,
	fauxToolCall,
	type TranscriptContext,
} from "@earendil-works/pi-roam/v1/worker";
import { PROMPT } from "../prompt.ts";

test("the compaction turn continues the live conversation, runs its tools and survives a restart", { timeout: 60_000 }, async (t) => {
	const plugin = import.meta.dirname + "/../..";
	const server = await testServer({ plugins: [plugin, TEST_MODEL_PROVIDER] }, ctx);
	t.after(() => server.close(ctx));
	const h = await testHarness(server, { plugins: [plugin], settings: "agent thing" }, ctx);
	t.after(() => h.close(ctx));
	const seen: { context: TranscriptContext; session?: string }[] = [];
	const say = (message: ReturnType<typeof fauxAssistantMessage>, hang = false) =>
		async (context: TranscriptContext, options?: { sessionId?: string; signal?: AbortSignal }) => {
			seen.push({ context: structuredClone(context), session: options?.sessionId });
			if (hang) await new Promise((stop) => options!.signal!.addEventListener("abort", stop));
			return message;
		};
	const text = (words: string) => fauxAssistantMessage([fauxText(words)]);
	const script = fauxAssistantMessage([fauxToolCall("codemode", { code: "return 6 * 7" })], { stopReason: "toolUse" });
	h.respond([say(text("live 1")), say(text("live 2"))]);
	for (const words of ["one", "two"]) await h.ask(words, ctx);

	h.respond([say(script), say(text("never sent"), true)]);
	const root = await (await h.harness(ctx)).durable.root(ctx);
	await root.configure({ compaction: { keepRecentTokens: 1 } }, ctx);
	const task = await root.compact(undefined, ctx);
	while (seen.length < 4) await new Promise((r) => setTimeout(r, 10));
	h.respond([say(text("the summary"))]);
	await h.restart(ctx);
	const { durable } = await h.harness(ctx);
	await durable.waitForTask(task, ctx);

	const [, live, first, , resumed] = seen;
	assert.deepEqual(first!.context.messages.slice(0, live!.context.messages.length), live!.context.messages);
	assert.deepEqual({ ...first!.context, messages: [] }, { ...live!.context, messages: [] }, "same tools");
	assert.equal(first!.context.messages.length, live!.context.messages.length + 2, "the last reply and the prompt, nothing else");
	assert.ok(JSON.stringify(first!.context.messages.at(-1)).includes(JSON.stringify(PROMPT).slice(1, -1)));
	assert.equal(first!.session, live!.session);
	assert.equal(seen.length, 5, "only the interrupted request is sent again");
	assert.match(JSON.stringify(resumed!.context.messages.slice(-1)), /42/, "the tool ran");
	assert.match(JSON.stringify((await (await durable.root(ctx)).context(ctx)).head?.model), /the summary/);
	assert.deepEqual(h.errors, []);
});
