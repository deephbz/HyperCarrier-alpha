// The report on a real server and worker with native subagents; only the model is scripted. Detects: an agent that
// reads something else than the pane, a read that changes the session, a subagent that sees past its swarm, a no-op or
// a summary by Pi Roam shown as the model's own, an agent past the shown ones that is not counted, and a report that a restart changes.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as ctx, withAbortSignal, withTicks } from "@earendil-works/pi-roam/v1";
import { conversationId, conversationKey } from "@earendil-works/pi-roam/v1/harness";
import { owner, testHarness, testServer, TEST_MODEL_PROVIDER, type TestHarness, type TestServer } from "@earendil-works/pi-roam/v1/testing";
import { fauxAssistantMessage, fauxText, fauxToolCall, LiveDoc, ROOT_CONVERSATION_ID } from "@earendil-works/pi-roam/v1/worker";
import { PROMPT } from "../../continuity/prompt.ts";
import { Diagnostics, LIMITS, type Report, type ToolResult } from "../contract.ts";
import { team } from "../report.ts";

const subagents = fileURLToPath(new URL("../plugins/subagents/", import.meta.resolve("@earendil-works/pi-roam/tsconfig.plugin.json")));
const ampi = fileURLToPath(new URL("../../", import.meta.url));
const main = conversationKey(ROOT_CONVERSATION_ID);
let server: TestServer;
before(async () => { server = await testServer({ plugins: [TEST_MODEL_PROVIDER, ampi] }, ctx); });
after(() => server.close(ctx));

const words = (content: unknown) => (typeof content === "string" ? content : (content as { text?: string }[]).map((part) => part.text ?? "").join(""));
/** A session whose agents run the script a message holds after `run:`. `summary` answers a compaction turn. */
async function session(body: (h: TestHarness, read: <T>(work: (read: any, root: any) => Promise<T>) => Promise<T>) => Promise<void>, summary = () => fauxAssistantMessage([fauxText("SUMMARY")])) {
	const h = await testHarness(server, { plugins: [subagents, ampi], settings: "agent thing" }, ctx);
	try {
		h.respond(Array.from({ length: 200 }, () => (request: { messages: readonly { role: string; content: unknown }[] }) => {
			const last = words(request.messages.at(-1)!.content);
			if (last.includes(PROMPT.slice(0, 60))) return summary();
			const code = request.messages.at(-1)!.role === "user" ? /run:([\s\S]*)$/.exec(last)?.[1] : undefined;
			return code ? fauxAssistantMessage([fauxToolCall("codemode", { code })], { stopReason: "toolUse" }) : fauxAssistantMessage([fauxText(request.messages.at(-1)!.role === "user" ? "ok" : last)]);
		}));
		const by = await owner(server, ctx);
		await body(h, (work) => h.host.root(async (root: any) => work(withTicks(await root.get(Diagnostics, { session: h.session }), "read"), root),
			withAbortSignal(AbortSignal.timeout(45_000), ctx), { principal: by }));
		assert.deepEqual(h.errors, []);
	} finally { await h.close(ctx); }
}
const say = async (h: TestHarness, text: string) => { await h.ask(text, ctx); await (await h.harness(ctx)).durable.waitForIdle(ctx); };
const compact = async (h: TestHarness) => {
	const { durable } = await h.harness(ctx);
	const root = await durable.root(ctx);
	await root.configure({ compaction: { keepRecentTokens: 1 } }, ctx);
	const task = await root.compact(undefined, ctx);
	await durable.waitForTask(task, ctx);
	return task;
};
/** Conversations of the subagents, by name. */
const agents = new Map<string, string>();
let asks = 0;
/** What the tool gave the agent `name`, or main. */
async function asked(h: TestHarness, input: object, name?: string): Promise<ToolResult> {
	const call = `return JSON.stringify(await tools.hc__ampi__diagnostics__read(${JSON.stringify(input)}))`;
	const { durable } = await h.harness(ctx);
	const id = name === undefined ? ROOT_CONVERSATION_ID : conversationId(agents.get(name) as never);
	await (await (await durable.conversation(id, ctx))!.submit({ type: "input", content: `run:${call}`, requestId: String(asks++) }, ctx)).wait(ctx);
	const { items } = await (await durable.conversation(id, ctx))!.entries({ order: "descending" }, 20, undefined, ctx);
	const said = items.flatMap(({ model }) => model ?? []).find(({ role }) => role === "assistant")!;
	return JSON.parse(/\{"status"[\s\S]*\}/.exec(words(said.content))![0]);
}
const steady = ({ compaction, team }: Report) => ({ problems: compaction?.problems, history: compaction?.history, nothingToDo: compaction?.nothingToDo, rows: team?.rows, agents: team?.agents.map(({ name, swarm, ledger }) => ({ name, swarm, ledger })) });

test("person and agent read one report; reading changes nothing; a restart changes nothing", { timeout: 90_000 }, () => session(async (h, read) => {
	const report = (ask: object = {}) => read<Report>((it, root) => it.report(ask, root));
	const first = await report();
	assert.equal(first.compaction!.verdict.state, "unused");
	assert.equal(first.team!.verdict.state, "unused");

	await say(h, "one");
	await say(h, "two");
	const task = await compact(h);
	await compact(h).catch(() => {});
	await say(h, "three");
	const after = (await report()).compaction!;
	const own = after.history.find(({ id }) => id === task)!;
	assert.equal(own.result, "placed");
	assert.equal(own.writer, "model");
	assert.equal(own.why, "manual");
	assert.ok(own.before! > 0 && own.after! > 0 && own.cost !== undefined && own.endedAt! >= own.startedAt!, JSON.stringify(own));
	assert.equal(after.verdict.state, "ok");
	const text = await read<any>((it, root) => it.summary({ conversation: main, id: task }, root));
	assert.equal(text.text, "SUMMARY");

	const spawn = ["a/one", "a/two", "b/one"].map((name) => `await tools.pi__subagents__tools__spawn({ name: ${JSON.stringify(name)}, task: "wait" });`).join("");
	await say(h, `run:${spawn} return JSON.stringify([
		await tools.hc__ampi__swarm__write({ swarm: "a/", rows: [{ key: "x", goal: "do x", owner: "a/one", state: "blocked" }, { key: "y", goal: "do y", owner: "a/two", needs: ["x"] }] }),
		await tools.hc__ampi__swarm__write({ swarm: "b/", rows: [{ key: "z", goal: "do z", owner: "b/one" }] })])`);
	const full = await report();
	for (const { name, conversation } of full.team!.agents) agents.set(name, conversation);
	assert.deepEqual([...agents.keys()].sort(), ["a/one", "a/two", "b/one"]);
	assert.deepEqual(full.team!.rows.map(({ swarm, key }) => swarm + key).sort(), ["a/x", "a/y", "b/z"]);
	assert.equal(full.team!.rows[0]!.key, "x", "what is blocked comes first");

	const told = await asked(h, {});
	assert.equal(told.status, "ok");
	const now = await report();
	assert.deepEqual(steady(told as Report), steady(now));

	const sub = await asked(h, {}, "a/one") as Report;
	assert.deepEqual([...new Set(sub.team!.rows.map(({ swarm }) => swarm))], ["a/"]);
	assert.deepEqual(sub.team!.agents.map(({ name }) => name).sort(), ["a/one", "a/two"]);
	assert.equal(sub.compaction!.name, "a/one");
	assert.equal((await asked(h, { conversation: main }, "a/one") as { code: string }).code, "conversation");
	assert.deepEqual(await asked(h, { conversation: main, compaction: task }, "a/one"), { status: "ok", clipped: false });

	const { durable } = await h.harness(ctx);
	let commits = 0;
	const observer = durable.observeCommits({ advance: () => { commits++; }, end() {} });
	// The ledger's own watchers rest a second or two after the last run.
	do { commits = 0; await new Promise((resolve) => setTimeout(resolve, 1_500)); } while (commits > 0);
	const last = await report();
	await report({ conversation: agents.get("b/one") });
	await read<any>((it, root) => it.summary({ conversation: main, id: task }, root));
	assert.equal(commits, 0, "a read stores nothing");
	await say(h, "four");
	assert.ok(commits > 0, "the count sees what is stored");
	observer.detach();
	await h.restart(ctx);
	assert.deepEqual(steady(await report()), steady(last));
}));

test("every agent counts, also those that the report leaves out, and one that needs a look is not left out", { timeout: 60_000 }, () => session(async (h, read) => {
	const last = LIMITS.agents;
	await say(h, `run:for (let at = 0; at <= ${last}; at++) await tools.pi__subagents__tools__spawn({ name: "w/" + at, task: "wait" });`);
	const { durable } = await h.harness(ctx);
	const { items } = await durable.commit((tx) => tx.scanConversations({}, 200), ctx);
	const before = (await read<Report>((it, root) => it.report({}, root))).team!;
	assert.match(before.verdict.text, /^0 of 101 agents working/);
	assert.deepEqual([before.agents.length, before.leftOut], [last, 1]);
	const hidden = items.find(({ id }) => id !== ROOT_CONVERSATION_ID && !before.agents.some(({ conversation }) => conversation === conversationKey(id)))!;
	await durable.commit(async (tx) => { (await tx.doc(LiveDoc, hidden.id)).runFailure = { taskId: 1 as never, inputs: [], reason: "model_error" }; }, ctx);
	const after = (await read<Report>((it, root) => it.report({}, root))).team!;
	assert.ok(after.agents.some(({ conversation, run }) => conversation === conversationKey(hidden.id) && run === "failed"));
}));

test("agents whose scripts wait in a circle are found, and only they; and stopping one ends it", { timeout: 60_000 }, () => session(async (h, read) => {
	const send = (to: string, message: string, wait: boolean) => `await tools.pi__subagents__tools__send(${JSON.stringify({ to, message, ...(wait && { wait }) })});`;
	// m/d waits for the circle without being in it. m/x and m/y are both busy, and each has a message from the other.
	const waits = { "m/a": "m/b", "m/b": "m/c", "m/c": "m/a", "m/d": "m/a", "m/slow": "m/a" };
	const names = [...Object.keys(waits), "m/x", "m/y"];
	await say(h, `run:${names.map((name) => `await tools.pi__subagents__tools__spawn({ name: "${name}", task: "wait" });`).join("")} return "spawned";`);
	const { durable } = await h.harness(ctx);
	const crossed = { "m/x": "m/y", "m/y": "m/x" };
	await h.ask(`run:${Object.entries(waits).map(([from, to]) => send(from, `run:${send(to, "Which port?", true)}`, false)).join("")}${Object.entries(crossed).map(([from, to]) => send(from, `run:${send(to, "Started", false)}${send("m/slow", "Done?", true)}`, false)).join("")} return "sent";`, ctx);
	const listed = (await read<Report>((it, root) => it.report({}, root))).team!.agents;
	const settings = { known: true, main, conversations: new Map(listed.map(({ name, conversation }) => [conversation, { name }])) } as never;
	const at = (later: number) => team({ durable, settings, now: Date.now() + later }, ctx);
	const until = async (done: (now: Awaited<ReturnType<typeof at>>) => boolean) => {
		for (const end = Date.now() + 20_000; ; await new Promise((resolve) => setTimeout(resolve, 50))) {
			const now = await at(2 * LIMITS.graceMs);
			if (done(now) || Date.now() > end) return now;
		}
	};
	const found = await until(({ problems, agents }) => problems.length > 0 && agents.filter(({ name, unread }) => /[xy]$/.test(name) && unread).length === 2);
	assert.deepEqual(found.agents.filter(({ name, run, unread }) => /[xy]$/.test(name) && run === "working" && unread).length, 2, "both busy, each with a message from the other");
	assert.deepEqual(found.problems.map(({ code }) => code), ["deadlock"]);
	assert.deepEqual([...found.problems[0]!.text.matchAll(/m\/\w+/g)].map(String).sort(), ["m/a", "m/b", "m/c"]);
	assert.deepEqual((await at(0)).problems, [], "not at once");
	await (await durable.conversation(conversationId(listed.find(({ name }) => name === "m/a")!.conversation), ctx))!.abort(ctx);
	assert.ok(!(await until(({ problems }) => !problems.some(({ code }) => code === "deadlock"))).problems.some(({ code }) => code === "deadlock"));
	assert.match(h.sections().get("codemode")!, /hc__ampi__diagnostics[\s\S]*hc__ampi__reach/);
}));
test("the size before and after is found past many entries that hold none", { timeout: 60_000 }, () => session(async (h, read) => {
	const { durable } = await h.harness(ctx);
	const crowd = () => durable.commit(async (tx) => {
		for (let at = 0; at < 60; at++) await tx.appendEntry(ROOT_CONVERSATION_ID, { kind: "test.note", model: [{ role: "user", content: `note ${at}`, timestamp: 1 }] });
	}, ctx);
	await say(h, "one");
	await say(h, "two");
	await crowd();
	await compact(h);
	await crowd();
	await say(h, "three");
	const [last] = (await read<Report>((it, root) => it.report({}, root))).compaction!.history;
	assert.ok(last!.before! > 0 && last!.after! > 0, JSON.stringify(last));
}));

test("a long history comes in pages, each compaction once", { timeout: 60_000 }, () => session(async (h, read) => {
	const tasks = [];
	for (let i = 0; i < 12; i++) {
		await say(h, `one ${i}`);
		await say(h, `two ${i}`);
		tasks.unshift(await compact(h));
	}
	const page = async (before?: number) => (await read<Report>((it, root) => it.report(before === undefined ? {} : { before }, root))).compaction!;
	const first = await page();
	assert.equal(first.history.length, LIMITS.history);
	const second = await page(first.before);
	assert.equal(second.before, undefined);
	assert.deepEqual([...first.history, ...second.history].map(({ id }) => id), tasks);
}));

test("Pi Roam's own summary is told apart, and what it cost stays unknown", { timeout: 60_000 }, () => session(async (h, read) => {
	await say(h, "one");
	await say(h, "two");
	const task = await compact(h);
	const { compaction } = await read<Report>((it, root) => it.report({}, root));
	const own = compaction!.history.find(({ id }) => id === task)!;
	assert.equal(own?.result, "placed", JSON.stringify([task, compaction, await (await h.harness(ctx)).durable.commit((tx) => tx.task(task), ctx)]));
	assert.equal(own.writer, "pi-roam");
	assert.equal(own.cost, undefined);
}, () => fauxAssistantMessage([])));
