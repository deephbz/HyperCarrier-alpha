// Exercise the public Durable fork reader and the pinned Arc accounting together, without inference.
import assert from "node:assert/strict";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/pi-roam/v1";
import { conversationKey, inputDraft } from "@earendil-works/pi-roam/v1/harness";
import { ids, owner, ROOT_CONVERSATION, TEST_MODEL_PROVIDER, testHarness, testServer } from "@earendil-works/pi-roam/v1/testing";
import { type Conversation, type EntryDraft, fauxAssistantMessage, fauxToolCall, ROOT_CONVERSATION_ID } from "@earendil-works/pi-roam/v1/worker";
import { fingerprint, storeAnswer } from "../construct.ts";
import { loadSource, projectReceipt } from "../source.ts";

const usage = {
	input: 3, output: 7, cacheRead: 8, cacheWrite: 2, totalTokens: 20, reasoning: 4,
	cost: { input: 0.125, output: 0.125, cacheRead: 0, cacheWrite: 0, total: 0.25 },
};

test("fork pages select Rarebits, retain only prose, and account for intervening usage in native order", async (t) => {
	const server = await testServer({ plugins: [TEST_MODEL_PROVIDER] }, ctx);
	t.after(() => server.close(ctx));
	const admin = await owner(server, ctx);
	const h = await testHarness(server, { plugins: [] }, ctx);
	try {
		const main = await (await h.harness(ctx)).durable.root(ctx);
		const ask = inputDraft({ kind: "person", name: "Human", person: admin.person }, "Check this", [], undefined,
			{ messages: 1, text: "private chat" });
		const first = await main.commit((tx) => tx.appendEntry(main.id, {
			...ask.entry, model: [{ role: "user", content: [...ask.content], timestamp: 901000 }],
		}), ctx);
		const fork = await main.fork(first.id, { ownership: { kind: "ownerless" } }, ctx);
		const conversation = conversationKey(fork.id);
		await assert.rejects(loadSource(main, h.session, conversation, ctx), /mismatch/);
		await main.commit((tx) => tx.appendEntry(main.id, { kind: "pi.user", model: [
			{ role: "user", content: "other branch", timestamp: 902000 },
		] }), ctx);
		const relay = inputDraft({ kind: "conversation", conversation: ROOT_CONVERSATION, name: "Peer" }, "private relay", []);
		const tail = await fork.commit(async (tx) => {
			for (let i = 0; i < 40; i++) await tx.appendEntry(fork.id, { kind: "test.marker" });
			await tx.appendEntry(fork.id, { ...relay.entry, model: [{ role: "user", content: [...relay.content], timestamp: 902000 }] });
			await tx.appendEntry(fork.id, { kind: "pi.assistant", model: [{
				...fauxAssistantMessage([{ type: "text", text: "Checking" }, fauxToolCall("private-tool", {})], { timestamp: 903000, stopReason: "toolUse" }), usage,
			}] });
			await tx.appendEntry(fork.id, { kind: "pi.tool-result", model: [{
				role: "toolResult", toolName: "private-tool", toolCallId: "call", isError: false, timestamp: 904000,
				content: [{ type: "text", text: "private result" }], usage,
			}] });
			await tx.appendEntry(fork.id, { kind: "pi.user", model: [
				{ role: "user", content: "<sender>literal</sender>", timestamp: 1800000 },
			] });
			await tx.appendEntry(fork.id, { kind: "pi.assistant", model: [{
				...fauxAssistantMessage("Complete", { timestamp: 1800001 }),
				usage: { ...usage, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
			}] });
			return tx.appendEntry(fork.id, { kind: "test.marker", data: { note: "private data" } });
		}, ctx);
		const input = await loadSource(fork, h.session, conversation, ctx);
		const { source, through } = input;
		assert.equal(through, tail.id);
		assert.equal(source.session, `${h.session}/${conversation}`);
		assert.equal(source.fingerprint, fingerprint(source.items));
		assert.doesNotMatch(JSON.stringify(source), /private|other branch/);
		assert.deepEqual(source.items.map(({ text, kind, owner }) => [text, kind, owner]), [
			["Check this", "user", true], ["Checking", "continuation", false],
			["<sender>literal</sender>", "user", false], ["Complete", "stop", false],
		]);
		const claim = (n: number) => {
			const { id, text } = source.items[n]!;
			return { text, cites: [{ id, quote: text }] };
		};
		const summary = { scope: claim(0), bullets: [{ ...claim(0), children: [claim(1)] }] };
		const receipt = storeAnswer({
			goal: claim(0), now: claim(3), points: [],
			chapters: [
				{ firstId: String(first.id), label: "Checked the request", closed: true, summary },
				{ firstId: source.items[2]!.id, label: "Finishing the check", closed: false, summary },
			],
		}, source, undefined, "2025-01-01T00:00:00Z", "scripted", []);
		assert.equal(receipt.chapters[0]!.tokens, 40);
		assert.equal(receipt.chapters[0]!.cost, 0.5);
		assert.equal(receipt.chapters[1]!.lastAt, new Date(1800001).toISOString());
		const projection = projectReceipt(input, receipt);
		assert.deepEqual(projection.origins, {
			[first.id]: ROOT_CONVERSATION, [source.items[1]!.id]: conversation, [source.items[3]!.id]: conversation,
		});
		assert.deepEqual(projection.unpriced, [2]);
		assert.deepEqual(projection.series, {
			start: 901000, end: 1800001, priced: false, bucketMs: 900000, buckets: [[900000, 40, 0.5], [1800000, 20, 0]],
		});
		// A partial checkpoint must not attribute usage or citations from a future window.
		const items = source.items.slice(0, 2);
		const entries = source.entries.filter((entry) => Number(entry.id) < Number(source.items[2]!.id));
		const partial = storeAnswer({
			goal: claim(0), now: claim(1), points: [], chapters: receipt.chapters.slice(0, 1),
		}, { ...source, items, entries, fingerprint: fingerprint(items) }, undefined, receipt.builtAt, receipt.model, []);
		const prefix = projectReceipt(input, partial);
		assert.deepEqual(prefix.unpriced, []);
		assert.equal(prefix.series?.priced, true);
		assert.deepEqual(prefix.series?.buckets, [[900000, 40, 0.5]]);
		assert.equal(prefix.origins[source.items[3]!.id], undefined);
		assert.throws(() => projectReceipt({ ...input, origins: {} }, receipt), /citation origin/);
		assert.throws(() => projectReceipt(input, { ...receipt, session: "other" }), /does not match/);
	} finally {
		await h.close(ctx);
	}
});

function history(count: number, draft: (n: number) => Omit<EntryDraft, "head">) {
	let remaining = count;
	const handle: Pick<Conversation, "id" | "entries"> = {
		id: ROOT_CONVERSATION_ID,
		async entries(_query, limit) {
			const items = Array.from({ length: Math.min(remaining, limit) }, () => {
				const n = remaining--;
				return { ...draft(n), id: ids.entry(n), conversationId: ROOT_CONVERSATION_ID };
			});
			return { items, next: remaining ? { remaining } : undefined };
		},
	};
	return loadSource(handle as Conversation, ids.session("sample"), ROOT_CONVERSATION, ctx);
}

test("the entry limit includes inert metadata; the byte limit applies only to retained Rarebit UTF-8", async () => {
	const marker = () => ({ kind: "legacy.metadata" });
	assert.equal((await history(200_000, marker)).through, 200_000);
	await assert.rejects(history(200_001, marker), /200,000 entries/);
	const text = "λ".repeat(512 * 1024);
	await assert.rejects(history(65, (n) => ({
		kind: "pi.user", model: [{ role: "user", content: text, timestamp: n }],
	})), /Rarebit prose exceeds 64 MiB/);
});

test("discarded image bytes are never read during the scan", async () => {
	const result = await history(32, (n) => ({
		kind: "pi.user", model: [{ role: "user", timestamp: n, content: [
			{ type: "text", text: `Keep ${n}` },
			{ type: "image", mimeType: "image/png", get data(): string { throw new Error("image read"); } },
		] }],
	}));
	assert.equal(result.source.items[0]!.text, "Keep 1");
	assert.equal(result.source.items.at(-1)!.text, "Keep 32");
});

// Opt in to writing a large disposable Durable history. Measure the read, not fixture construction.
if (process.env.AMPI_ARC_BENCH === "1") test("30,000 committed entries with 2 MiB images", async (t) => {
	const server = await testServer({ plugins: [TEST_MODEL_PROVIDER] }, ctx);
	t.after(() => server.close(ctx));
	const h = await testHarness(server, { plugins: [] }, ctx);
	try {
		const main = await (await h.harness(ctx)).durable.root(ctx);
		const image = Buffer.alloc(2 * 1024 * 1024, 1).toString("base64");
		const count = 30_000;
		let through = 0;
		function record(n: number): EntryDraft {
			if (n >= 17_050) return { kind: "legacy.metadata", data: { row: n } };
			if (n >= 17_000) return { kind: "pi.compaction", data: { sequence: n } };
			const timestamp = 1_700_000_000_000 + n;
			const text = `Synthetic ${n} ` + "evidence ".repeat(64);
			if (n % 2) return { kind: "pi.assistant", model: [{ ...fauxAssistantMessage(text, { timestamp }), usage }] };
			return { kind: "pi.user", model: [{ role: "user", timestamp, content: n % 1000 ? text : [
				{ type: "text", text }, { type: "image", mimeType: "image/png", data: image },
			] }] };
		}
		for (let i = 0; i < count; i += 250) {
			await main.commit(async (tx) => {
				for (let n = i; n < Math.min(i + 250, count); n++)
					through = (await tx.appendEntry(main.id, record(n))).id;
			}, ctx);
		}
		await h.restart(ctx);
		const fresh = await (await h.harness(ctx)).durable.root(ctx);
		global.gc?.();
		const baseline = process.memoryUsage.rss();
		let peak = baseline;
		const observe: Pick<Conversation, "id" | "entries"> = {
			id: fresh.id,
			async entries(...args) {
				const page = await fresh.entries(...args);
				peak = Math.max(peak, process.memoryUsage.rss());
				return page;
			},
		};
		const start = performance.now();
		const input = await loadSource(observe as Conversation, h.session, ROOT_CONVERSATION, ctx);
		const ms = performance.now() - start;
		peak = Math.max(peak, process.memoryUsage.rss());
		const mib = (bytes: number) => (bytes / 1024 / 1024).toFixed(1);
		t.diagnostic(`${ms.toFixed(1)} ms, RSS ${mib(baseline)} → ${mib(peak)} MiB peak sampled per page, process high water ${mib(process.resourceUsage().maxRSS * 1024)} MiB`);
		assert.equal(input.source.entries.length, count);
		assert.equal(input.source.items.length, 17_000);
		assert.equal(input.through, through);
	} finally {
		await h.close(ctx);
	}
});
