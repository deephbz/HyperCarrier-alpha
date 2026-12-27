// The recorder in a real session worker, and the records in the session's file as another program finds them.
import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/pi-roam/v1";
import { TEST_MODEL_PROVIDER, testHarness, testServer } from "@earendil-works/pi-roam/v1/testing";
import { fauxAssistantMessage, fauxText, ROOT_CONVERSATION_ID } from "@earendil-works/pi-roam/v1/worker";
import { type Timing, TimingDoc } from "../contract.ts";

const ampi = fileURLToPath(new URL("../../", import.meta.url));

test("the plugin records each answer, and a record outlives its worker", async (t) => {
	const server = await testServer({ plugins: [TEST_MODEL_PROVIDER, ampi] }, ctx);
	t.after(() => server.close(ctx));
	const h = await testHarness(server, { plugins: [ampi] }, ctx);
	t.after(() => h.close(ctx));
	const kept = async () => {
		const { durable } = await h.harness(ctx);
		const page = await (await durable.conversation(ROOT_CONVERSATION_ID, ctx))!.entries({ order: "ascending" }, 100, undefined, ctx);
		return Promise.all(page.items.filter(({ kind }) => kind === "pi.assistant").map(async (entry) => {
			// The record follows its answer; nothing waits for it.
			for (let tries = 0; ; tries++) {
				const timing: Timing | undefined = await durable.snapshot(TimingDoc, ROOT_CONVERSATION_ID, String(entry.id), ctx);
				if (timing !== undefined || tries === 100) return { start: entry.model![0]!.timestamp, timing };
				await new Promise((resolve) => setTimeout(resolve, 10));
			}
		}));
	};
	h.respond([fauxAssistantMessage([fauxText("one")]), fauxAssistantMessage([fauxText("two")])]);
	await h.ask("Hello", ctx);
	await h.ask("Again", ctx);
	const before = await kept();
	assert.equal(before.length, 2);
	for (const { start, timing } of before) assert.equal(timing?.start, start);
	await h.restart(ctx);
	assert.deepEqual(await kept(), before);
	h.respond([fauxAssistantMessage([fauxText("three")])]);
	await h.ask("And now", ctx);
	assert.equal((await kept()).filter(({ timing }) => timing !== undefined).length, 3);
	assert.deepEqual(h.errors, []);
});
