// The compaction turn on six vendors' real request formats, and what the random histories in properties.test.ts do not
// look at: instructions, usage, stopping a running tool, the visible fallback and the pause after repeated failure.
import assert from "node:assert/strict";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/pi-roam/v1";
import { CompactionEntry, loadProvider } from "@earendil-works/pi-roam/v1/worker";
import { HIDDEN, open, WINDOW } from "./support.ts";

type Json = null | string | number | boolean | Json[] | { [key: string]: Json };
type Item = { role?: string; content?: Json };
/** Without cache marks, which move to the newest message, and with one spelling of plain text. */
function plain(value: Json): Json {
	if (Array.isArray(value)) return value.map(plain);
	if (!value || typeof value !== "object") return value;
	return Object.fromEntries(Object.entries(value).flatMap(([key, v]) =>
		key === "cache_control" ? [] : [[key, key === "content" && typeof v === "string" ? [{ type: "text", text: v }] : plain(v)]]));
}
function split(body: unknown) {
	// The output limit follows the room left in the window; it is not part of the cached prompt.
	const { messages, input, contents, max_tokens: _, ...head } = plain(body as Json) as Record<string, Json>;
	const items = (messages ?? input ?? contents) as Item[];
	// Anthropic's effort control is an empty system message that always comes last.
	return { head, items: items.filter((m) => !(m.role === "system" && Array.isArray(m.content) && m.content.length === 0)) };
}

for (const vendor of ["anthropic", "openai", "openai-codex", "google", "mistral", "deepseek"])
	test(`${vendor}: the compaction turn extends the live request, thinking included`, { timeout: 20_000 }, async (t) => {
		const provider = await loadProvider(vendor);
		const base = provider?.getModels().find((m) => m.reasoning && m.contextWindow >= 100_000);
		assert.ok(provider && base);
		// The third reply passes the background threshold, so the fourth request starts the compaction.
		const c = await open(t, ({ kind }, nth) => (kind !== "live" ? {} : nth === 1 ? { tool: "look" } : { tokens: nth === 3 ? WINDOW - 45_000 : 100 }), {
			base, wire: (m, context, options) => provider.streamSimple(m, context, options),
		});
		for (const words of ["first", "second", "third", "fourth"]) await c.say(words);
		assert.deepEqual([c.of("turn").length, c.of("native").length, c.errors], [1, 0, []]);
		const turn = c.of("turn")[0]!, ask = split(turn.body);
		const live = c.of("live").map((call) => split(call.body))
			.findLast(({ items }) => JSON.stringify(ask.items.slice(0, items.length)) === JSON.stringify(items));
		assert.ok(live && live.items.length >= 6, "a whole live request is the start of the compaction request");
		assert.deepEqual(ask.head, live.head, "same system, tools and settings");
		assert.ok(JSON.stringify(turn.body).includes('"look"'), "tools stay declared");
		const text = JSON.stringify(ask.items);
		assert.ok([HIDDEN, Buffer.from(HIDDEN).toString("base64").slice(0, 18), "thought live 1"].some((s) => text.includes(s)));
		assert.equal(turn.options?.sessionId, c.of("live")[0]!.options?.sessionId);
		assert.match(await c.head(), /turn 1/);
	});

test("a manual compaction is the same turn, with the person's instructions and recorded usage", async (t) => {
	const c = await open(t, () => ({}));
	for (const words of ["one", "two"]) await c.say(words);
	await c.compact("focus on X");
	const { messages } = c.of("turn")[0]!.context;
	assert.match(JSON.stringify(messages.at(-1)), /Additional focus: focus on X/);
	assert.match(JSON.stringify(messages), /live 2/, "the newest reply is included");
	assert.match(await c.head(), /turn 1/);
	assert.equal(c.of("native").length, 0);
	assert.deepEqual(c.receipts, [{ prompt: 100, cacheRead: 0, cost: 0.01 }]);
});

test("a stopped compaction stops its turn", async (t) => {
	const c = await open(t, ({ kind }) => (kind === "turn" ? { tool: "look" } : {}));
	for (const words of ["one", "two"]) await c.say(words);
	c.hold(new Promise(() => {}));
	const task = await c.root.compact(undefined, ctx);
	const tools = async () => (await c.harness.inspect(ctx)).tasks.filter(({ record }) => record.kind === "pi.tool");
	while (!(await tools()).length) await new Promise((r) => setTimeout(r, 5));
	await c.harness.abortTask(task, ctx);
	await c.harness.waitForTask(task, ctx);
	assert.deepEqual([(await tools()).length, c.of("native").length, await c.head()], [0, 0, "null"]);
});

test("a failed turn falls back to Pi Roam's summarizer and says so", async (t) => {
	const c = await open(t, ({ kind }) => (kind === "turn" ? { error: "provider text" } : {}));
	for (const words of ["one", "two"]) await c.say(words);
	await c.compact();
	assert.match(await c.head(), /native 1/);
	assert.equal(c.receipts.at(-1)!.failed, true);
	assert.match(c.errors.join(), /Turn compaction gave no summary/);
});

test("after both summaries fail, background compaction waits for one that succeeds", async (t) => {
	let broken = true;
	const c = await open(t, ({ kind }) => (kind === "live" ? { tokens: WINDOW - 45_000 } : broken ? { error: "down" } : {}));
	for (const words of ["one", "two", "three", "four"]) await c.say(words);
	assert.deepEqual([c.of("turn").length, c.of("native").length], [1, 1], "paid once, not at every request");
	broken = false;
	await c.compact();
	assert.match(await c.head(), /turn 2/);
	for (const words of ["five", "six"]) await c.say(words);
	assert.ok(c.of("turn").length >= 3, "automatic again");
	const entries = (await c.root.entries({}, 100, undefined, ctx)).items;
	assert.ok(entries.filter((e) => CompactionEntry.is(e)).length >= 2);
});

test("a full context is compacted with a turn also after a failure", async (t) => {
	let broken = true, tokens = WINDOW - 45_000;
	const c = await open(t, ({ kind }) => (kind === "live" ? { tokens } : broken ? { error: "down" } : {}));
	for (const words of ["one", "two", "three"]) await c.say(words);
	assert.deepEqual([c.of("turn").length, c.of("native").length], [1, 1]);
	broken = false;
	tokens = WINDOW - 1_000;
	for (const words of ["four", "five"]) await c.say(words);
	assert.match(await c.head(), /turn 2/);
	assert.equal(c.of("native").length, 1);
});
