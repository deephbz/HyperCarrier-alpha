// Worker boundary: committed metadata, replay after restart and no inherited charges.
import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/pi-roam/v1";
import { conversationKey } from "@earendil-works/pi-roam/v1/harness";
import {
	ids,
	owner,
	ROOT_CONVERSATION,
	TEST_MODEL_PROVIDER,
	testHarness,
	testServer,
} from "@earendil-works/pi-roam/v1/testing";
import {
	fauxAssistantMessage,
	ROOT_CONVERSATION_ID,
	type EntryRecord,
} from "@earendil-works/pi-roam/v1/worker";
import { Metrics } from "../contract.ts";
import { MetricsDatabase } from "../database.ts";
import { metricEvent } from "../worker.ts";

const usage = {
	input: 7,
	output: 11,
	cacheRead: 20,
	cacheWrite: 2,
	totalTokens: 40,
	reasoning: 4,
	cost: { input: 0.25, output: 0.5, cacheRead: 0, cacheWrite: 0, total: 0.75 },
};

test("the wire has only bounded usage, time, source, message bit and event kind, even on tool failure", () => {
	const entry: EntryRecord = {
		id: ids.entry(10),
		conversationId: ROOT_CONVERSATION_ID,
		kind: "pi.tool-result",
		data: { private: "private-data" },
		model: [
			{
				role: "toolResult",
				timestamp: 100,
				toolName: "private-name",
				toolCallId: "private-call",
				isError: true,
				details: { text: "private-details" },
				content: [{ type: "text", text: "private-content" }],
				usage,
			},
		],
	};
	assert.deepEqual(metricEvent(entry), {
		entry: 10,
		at: 100,
		kind: "error",
		usage: { input: 7, output: 11, cacheRead: 20, cacheWrite: 2, cost: 0.75 },
	});
	const failure = fauxAssistantMessage("private-message", {
		stopReason: "error",
		errorMessage: "private-reason",
		timestamp: 200,
	});
	const assistant = (input: number, cost: number) =>
		metricEvent({
			...entry,
			kind: "pi.assistant",
			model: [
				{
					...failure,
					usage: { ...usage, input, cost: { ...usage.cost, total: cost } },
				},
			],
		});
	assert.deepEqual(assistant(1, NaN), {
		entry: 10,
		at: 200,
		kind: "error",
		addressable: true,
		usage: { input: 1, output: 11, cacheRead: 20, cacheWrite: 2 },
	});
	assert.deepEqual(assistant(-1, 0), {
		entry: 10,
		at: 200,
		kind: "error",
		addressable: true,
	});
	assert.equal(metricEvent({ ...entry, model: [] }), undefined);
});

test("hour links skip tool results, compactions and assistant steps without words", (t) => {
	const db = new MetricsDatabase(":memory:");
	t.after(() => db.close());
	const session = ids.session("lane");
	const hour = 3_600_000;
	const now = 100 * hour;
	const step = (timestamp: number, text: string, id: string) => ({
		kind: "pi.assistant",
		model: [
			fauxAssistantMessage(
				[
					{ type: "thinking", thinking: "private" },
					{ type: "text", text },
					{ type: "toolCall", id, name: "inspect", arguments: {} },
				],
				{ timestamp, stopReason: "toolUse" },
			),
		],
	});
	const entries: Omit<EntryRecord, "id" | "conversationId">[] = [
		step(now - 3 * hour, "checking", "c"),
		{
			kind: "pi.tool-result",
			model: [
				{
					role: "toolResult",
					toolCallId: "c",
					toolName: "inspect",
					content: [],
					isError: false,
					timestamp: now - 3 * hour + 1,
				},
			],
		},
		{
			kind: "pi.user",
			model: [{ role: "user", content: "question", timestamp: now - 2 * hour }],
		},
		{
			kind: "pi.compaction",
			model: [
				{ role: "user", content: "summary", timestamp: now - 2 * hour + 1 },
			],
		},
		step(now - hour, " ", "d"),
	];
	const events = entries.map((entry, i) => {
		const event = metricEvent({
			...entry,
			conversationId: ROOT_CONVERSATION_ID,
			id: ids.entry(i + 1),
		});
		assert.ok(event);
		return event;
	});
	const { generation } = db.bookmark(session, ROOT_CONVERSATION)!;
	db.index(
		session,
		{
			generation,
			conversation: ROOT_CONVERSATION,
			after: 0,
			through: ids.entry(entries.length),
			events,
		},
		now,
	);
	assert.deepEqual(
		db.timeline([session], now).buckets.map((b) => [b.entry, b.message]),
		[
			[5, undefined],
			[4, 3],
			[2, 1],
		],
	);
});

test("one open worker catches up multi-page history across restart; a fork reports only its own originals", async (t) => {
	const plugin = import.meta.dirname + "/../..";
	const server = await testServer(
		{ plugins: [plugin, TEST_MODEL_PROVIDER] },
		ctx,
	);
	t.after(() => server.close(ctx));
	const admin = await owner(server, ctx);
	const h = await testHarness(server, { plugins: [plugin] }, ctx);
	try {
		h.respond([fauxAssistantMessage("Acknowledged")]);
		assert.equal((await h.ask("Review the artifact", ctx)).status, "done");
		const durable = (await h.harness(ctx)).durable;
		const main = await durable.root(ctx);
		const stamp = Date.now() - 2 * 3600000;
		const message = {
			...fauxAssistantMessage("not for export", { timestamp: stamp }),
			usage,
		};
		const original = await main.commit(
			(tx) =>
				tx.appendEntry(main.id, { kind: "pi.assistant", model: [message] }),
			ctx,
		);
		const fork = await main.fork(
			original.id,
			{ ownership: { kind: "ownerless" } },
			ctx,
		);
		const inherited = await fork.entries(
			{ maxEntryId: original.id },
			1,
			undefined,
			ctx,
		);
		assert.equal(inherited.items[0]?.conversationId, main.id);
		const tail = await fork.commit(async (tx) => {
			// More than one materialized page. Untimed entries still advance the bookmark.
			for (let i = 0; i < 70; i++)
				await tx.appendEntry(fork.id, { kind: "test.marker" });
			return tx.appendEntry(fork.id, {
				kind: "pi.assistant",
				model: [{ ...message, stopReason: "error", errorMessage: "private" }],
			});
		}, ctx);
		await h.restart(ctx);
		const read = () =>
			server.host.root(
				async (root) =>
					(await root.get(Metrics, {})).timeline(
						{ sessions: [h.session] },
						root,
					),
				ctx,
				{ principal: admin },
			);
		const branch = conversationKey(fork.id);
		// The timeline is a snapshot method, not live state. Wait for committed worker progress, not a fixed delay.
		const deadline = AbortSignal.timeout(30000);
		let snapshot = await read();
		while (
			!snapshot.buckets.some((b) => b.entry === tail.id) ||
			!snapshot.buckets.some((b) => b.entry === original.id)
		) {
			await delay(30, undefined, { signal: deadline });
			snapshot = await read();
		}
		assert.equal(snapshot.truncated, false);
		const { buckets } = snapshot;
		assert.equal(
			buckets.reduce((n, b) => n + b.inputs, 0),
			1,
		);
		const hour = Math.floor(stamp / 3600000) * 3600000;
		const recent = buckets.filter((b) => b.hour === hour);
		assert.equal(recent.length, 2);
		for (const [conversation, entry] of [
			[ROOT_CONVERSATION, original.id],
			[branch, tail.id],
		] as const) {
			const row = recent.find((b) => b.conversation === conversation);
			assert.deepEqual(row, {
				session: h.session,
				conversation,
				entry,
				message: entry,
				at: stamp,
				hour,
				events: 1,
				inputs: 0,
				assistants: Number(conversation === ROOT_CONVERSATION),
				tools: 0,
				errors: Number(conversation === branch),
				input: 7,
				output: 11,
				cacheRead: 20,
				cacheWrite: 2,
				cost: 0.75,
				usageCount: 1,
				costCount: 1,
			});
		}
		// Catch a later commit without another attach. Expired originals must not enter the timeline.
		const resumed = await (await h.harness(ctx)).durable.root(ctx);
		const live = await resumed.commit(async (tx) => {
			await tx.appendEntry(resumed.id, {
				kind: "pi.assistant",
				model: [{ ...message, timestamp: stamp - 96 * 3600000 }],
			});
			return tx.appendEntry(resumed.id, {
				kind: "pi.assistant",
				model: [{ ...message, timestamp: stamp + 1 }],
			});
		}, ctx);
		do {
			await delay(30, undefined, { signal: deadline });
			snapshot = await read();
		} while (!snapshot.buckets.some((b) => b.entry === live.id));
		assert.equal(
			snapshot.buckets.reduce((sum, b) => sum + b.output, 0) -
				buckets.reduce((sum, b) => sum + b.output, 0),
			usage.output,
		);
		assert.deepEqual(h.errors, []);
	} finally {
		await h.close(ctx);
	}
});
