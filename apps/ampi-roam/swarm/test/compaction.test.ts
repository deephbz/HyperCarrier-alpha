// Compaction in the middle of a swarm's work, on a real worker with a restart while the summary is written: main's
// conversation, then a subagent's, while rows are open and messages arrive. Detects: a ledger message that neither the
// summary's writer saw nor the context still holds, a row or status that a compaction loses or repeats, work that
// stops because an agent was compacted, and a compaction turn that reaches beyond what its agent may do.
import assert from "node:assert/strict";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/pi-roam/v1";
import type { TestHarness } from "@earendil-works/pi-roam/v1/testing";
import { type ConversationId, ROOT_CONVERSATION_ID } from "@earendil-works/pi-roam/v1/worker";
import { every, inputs, named, notices, type Play, quiet, session, spawn, type Step, write } from "./session.ts";

const rest = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function eventually(what: string, done: () => Promise<boolean>) {
	for (const deadline = Date.now() + 20_000; !(await done()); await rest(25)) assert.ok(Date.now() < deadline, what);
}
/** What the ledger said to a conversation. */
const told = async (h: TestHarness, id: ConversationId) =>
	(await inputs(h, id)).filter(({ text }) => /changed for you|Team status|is working any more/.test(text)).map(({ text }) => text);
const plain = (text: string) => text.replaceAll("\\n", "\n").replaceAll("\\", "");
async function context(h: TestHarness, id: ConversationId): Promise<string> {
	const conversation = await (await h.harness(ctx)).durable.conversation(id, ctx);
	return plain(JSON.stringify((await conversation!.context(ctx)).messages));
}

/** Answers a compaction's request with a summary that names the agent; it holds the first one until `open`. */
class Compaction {
	readonly reached = Promise.withResolvers<void>();
	readonly open = Promise.withResolvers<void>();
	/** All that each request for a summary was shown. The summary carries its number: after a restart Pi Roam may choose a
	 * later cut, and then the turn for the earlier one still runs beside the turn that counts. */
	readonly seen: string[] = [];
	/** What the summary's turn does before it answers. */
	readonly first: string;
	constructor(first = "") { this.first = first; }
	async answer(agent: string, said: readonly string[]): Promise<Step> {
		const mark = `SUMMARY ${this.seen.push(said.join("\n")) - 1} of agent:${agent}`;
		this.reached.resolve();
		await this.open.promise;
		const last = said.at(-1)!;
		if (last.includes("SUMMARY")) return last.slice(last.indexOf("SUMMARY"));
		return this.first ? { run: `${this.first}return "${mark} " + JSON.stringify(out);` } : mark;
	}
	/** Compacts all but the last message; `during` and a restart come while the summary is written. */
	async run(h: TestHarness, id: ConversationId, during: () => Promise<void>) {
		const conversation = (await (await h.harness(ctx)).durable.conversation(id, ctx))!;
		await conversation.configure({ compaction: { keepRecentTokens: 1 } }, ctx);
		const task = await conversation.compact(undefined, ctx);
		await this.reached.promise;
		await during();
		const restarted = h.restart(ctx);
		this.open.resolve();
		await restarted;
		await (await h.harness(ctx)).durable.waitForTask(task, ctx);
		const left = await context(h, id);
		const placed = /SUMMARY (\d+) of agent/.exec(left);
		assert.ok(placed, "the summary took the history's place");
		const seen = this.seen[Number(placed[1])]!;
		for (const text of await told(h, id)) assert.ok(left.includes(text) || seen.includes(text), `kept or summarized: ${text}`);
	}
}
const compacting = (last: string) => /This is a compaction step|SUMMARY/.test(last);

/** Every row is done, main was told so, and nothing more comes. */
async function finished(h: TestHarness, count: number) {
	await eventually("main is told of the end", async () => (await notices(h)).some((text) => text.includes(`a/ ${count} done.`)));
	await quiet(h);
	const before = (await notices(h)).length;
	await rest(1500);
	assert.equal((await notices(h)).length, before, "finished work is silent");
}
const row = (last: string) => /\{"key":"(\w+)","version":(\d+)[^\n]*"yours":true,"state":"open"/.exec(last);

test("main is compacted while work is open: no row, message or status is lost", async () => {
	const compaction = new Compaction();
	const play: Play = (agent, last, said) => {
		if (compacting(last)) return compaction.answer(said.join().includes("agent:") && agent !== "main" ? agent : "main", said);
		if (agent === "main") {
			if (last.endsWith("ask: go")) return { run: every(400) + spawn("a/one", "a/two") + write({ swarm: "a/", rows: [
				{ key: "x", goal: "X", owner: "a/one" }, { key: "y", goal: "Y", owner: "a/two", needs: ["x"] }] }) };
			if (last.endsWith("ask: unblock")) return { run: write({ swarm: "a/", rows: [{ key: "x", version: 2, state: "open", note: "Here is the key" }] }) };
			return "ok";
		}
		const mine = row(last);
		if (mine === null) return "ok";
		return { run: write({ rows: [{ key: mine[1], version: Number(mine[2]), state: mine[1] === "x" && mine[2] === "1" ? "blocked" : "done" }] }) };
	};
	await session(play, async (h) => {
		await h.ask("ask: go", ctx);
		await quiet(h);
		await compaction.run(h, ROOT_CONVERSATION_ID, async () => {
			const before = (await told(h, ROOT_CONVERSATION_ID)).length;
			await eventually("a status reaches main meanwhile", async () => (await told(h, ROOT_CONVERSATION_ID)).length > before);
		});
		const after = (await notices(h)).length;
		await eventually("the status goes on", async () => (await notices(h)).length > after);
		await h.ask("ask: unblock", ctx);
		await finished(h, 2);
	});
});

test("a subagent is compacted while it owns work: it hears all, finishes it, and its compaction stays in its swarm", async () => {
	const compaction = new Compaction(`const out = {};
		const run = async (name, call) => { try { out[name] = await call(); } catch (error) { out[name] = { thrown: String(error) }; } };
		await run("read", () => tools.hc__ampi__swarm__read({}));
		await run("other", () => tools.hc__ampi__swarm__read({ swarm: "docs" }));
		await run("status", () => tools.hc__ampi__swarm__status({ minutes: 1 }));
		for (const to of ["docs", "a/two", "main"]) await run("send " + to, () => tools.pi__subagents__tools__send({ to, message: "psst" }));
		await run("answer", () => tools.pi__subagents__tools__answer({ name: "docs" }));
		await run("spawn", () => tools.pi__subagents__tools__spawn({ name: "a/ghost", task: "agent:a/ghost" }));
	`);
	const play: Play = (agent, last, said) => {
		if (compacting(last)) return compaction.answer(agent, said);
		if (agent === "main") {
			if (last.endsWith("ask: go")) return { run: spawn("a/one", "a/two", "docs") + write({ swarm: "a/", rows: [
				{ key: "x", goal: "X", owner: "a/one" }, { key: "y", goal: "Y" }, { key: "z", goal: "Z", owner: "a/two", needs: ["x", "y"] }] }) };
			if (last.endsWith("ask: more")) return { run: write({ swarm: "a/", rows: [{ key: "y", version: 1, owner: "a/one" }] }) };
			if (last.endsWith("ask: now")) return { run: `await tools.pi__subagents__tools__send({ to: "a/one", message: "finish" });` };
			return "ok";
		}
		if (agent === "a/one") return last.endsWith("finish") ? { run: write({ rows: [{ key: "x", version: 1, state: "done" }, { key: "y", version: 2, state: "done" }] }) } : "ok";
		const mine = row(last);
		return mine === null ? "ok" : { run: write({ rows: [{ key: mine[1], version: Number(mine[2]), state: "done" }] }) };
	};
	await session(play, async (h) => {
		await h.ask("ask: go", ctx);
		await quiet(h);
		const one = await named(h, "a/one");
		await compaction.run(h, one, async () => {
			await h.ask("ask: more", ctx);
			await eventually("a new row reaches it meanwhile", async () => (await told(h, one)).length === 2);
		});
		const left = await context(h, one);
		assert.match(left, /"you":"a\/one"/, "its compaction reads the ledger as the agent it is a turn of");
		assert.match(left, /"other":\{"status":"refused","code":"swarm"/);
		for (const call of ["status", "send docs", "send a/two", "send main", "answer", "spawn"]) assert.match(left, new RegExp(`"${call}":\\{"thrown"`), `${call} is refused`);
		assert.ok(!(await inputs(h, await named(h, "docs"))).some(({ text }) => text.includes("psst")));
		await h.ask("ask: now", ctx);
		await finished(h, 3);
	});
});
