// Open work never stops silently, and finished work costs nothing: the status messages main gets.
import assert from "node:assert/strict";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/pi-roam/v1";
import { ROOT_CONVERSATION_ID } from "@earendil-works/pi-roam/v1/worker";
import type { TestHarness } from "@earendil-works/pi-roam/v1/testing";
import { CLOCK, every, live, notices, quiet, session, spawn, write } from "./session.ts";

const rest = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const statuses = async (h: TestHarness) => (await notices(h)).filter((text) => text.includes("Team status"));
async function reach(h: TestHarness, count: number) {
	for (const deadline = Date.now() + 20_000; (await statuses(h)).length < count; await rest(25)) assert.ok(Date.now() < deadline, `${count} statuses`);
}
const clocks = async (h: TestHarness) => (await h.harness(ctx)).durable.commit(async (tx) => (await live(tx, CLOCK)).length, ctx);
const STEP = 300;

test("main that ended its run with work open is told again and again, also after a restart, and never once all is finished", async () => {
	await session((agent, last) => {
		if (agent !== "main") return "finished";
		if (last.endsWith("go")) return { run: every(STEP) + spawn("a/one") + write({ swarm: "a/", rows: [{ key: "x", goal: "X" }, { key: "y", goal: "Y", needs: ["x"] }] }) };
		if (last.endsWith("finish")) return { run: write({ swarm: "a/", rows: [{ key: "x", version: 1, state: "done" }, { key: "y", version: 1, state: "failed" }] }) };
		return "I will wait.";
	}, async (h) => {
		await h.ask("go", ctx);
		await reach(h, 2);
		await h.restart(ctx);
		await reach(h, 4);
		const [text] = await statuses(h);
		assert.match(text, /a\/ 2 open\. Agents: a\/one idle\./);
		assert.match(text, /- y \(version 1\): open, nobody, waits for x \(open\)/);
		await h.ask("finish", ctx);
		await quiet(h);
		const sent = (await notices(h)).length;
		await rest(4 * STEP);
		assert.equal((await notices(h)).length, sent);
		assert.equal(await clocks(h), 0, "no clock keeps the worker up");
	});
});

test("a main agent that a person stopped is left alone until it runs again; one that failed is not", async () => {
	const hang = Promise.withResolvers<string>();
	await session((agent, last) => {
		if (agent !== "main") return "finished";
		if (last.endsWith("go")) return { run: every(STEP) + write({ swarm: "a/", rows: [{ key: "x", goal: "X" }] }) };
		if (last.endsWith("think")) return hang.promise;
		if (last.endsWith("break")) return { fail: "invalid request" };
		return "ok";
	}, async (h) => {
		await h.ask("go", ctx);
		const { durable } = await h.harness(ctx);
		const main = (await durable.conversation(ROOT_CONVERSATION_ID, ctx))!;
		const thinking = h.ask("think", ctx).catch(() => undefined);
		await rest(STEP);
		const stopping = main.abort(ctx);
		hang.resolve("late");
		await Promise.all([stopping, thinking]);
		const sent = (await statuses(h)).length;
		await rest(4 * STEP);
		assert.equal((await statuses(h)).length, sent);
		await h.ask("hello", ctx);
		await reach(h, sent + 1);
		await h.ask("break", ctx);
		const broken = (await statuses(h)).length;
		await reach(h, broken + 1);
	});
});
