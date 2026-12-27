// Native pages are newest-last and inclusive; the textual query never leaves this process.
import assert from "node:assert/strict";
import test from "node:test";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { scan, limits, type Position, type ReadPage } from "../scan.ts";

const target = { session: ids.session("reviews"), conversation: ids.conversation("23") };
const initial = (): Position => ({ through: ids.entry(4001), scanned: 0, hits: [] });
function item(id: number, content: string) {
	return { id, conversationId: id === 1001 ? 1 : 23, kind: "pi.user", model: [{ role: "user", content }] };
}
function pages(text: (id: number) => string): ReadPage {
	return async (query) => {
		assert.deepEqual(Object.keys(query).sort(), ["limit", "maxEntry", "order"]);
		assert.equal(query.limit, 100);
		const count = Math.min(query.limit, (query.maxEntry! + 1) / 2);
		const items = Array.from({ length: count }, (_, i) => {
			const id = query.maxEntry! - 2 * (count - 1 - i);
			return item(id, text(id));
		});
		return { items, more: items[0]!.id > 1 };
	};
}

test("one bounded worker search recovers an inherited decision 1500 entries back across noncontiguous IDs", async () => {
	let current = initial();
	const progress: number[] = [];
	const status = await scan(
		target,
		"CHOOSE blue",
		current,
		pages((id) => (id === 1001 ? "We choose blue today" : "ordinary")),
		new AbortController().signal,
		(next) => {
			progress.push(next.scanned);
			current = next;
		},
	);
	assert.equal(status, "pages");
	assert.equal(progress.length, limits.pages);
	assert.equal(current.scanned, 1981);
	assert.deepEqual(
		current.hits.map((hit) => hit.source),
		[{ ...target, origin: 1, entry: 1001 }],
	);
	const end = await scan(
		target,
		"CHOOSE blue",
		{ ...current, hits: [] },
		pages(() => ""),
		new AbortController().signal,
		(next) => {
			current = next;
		},
	);
	assert.equal(end, "start");
	assert.equal(current.scanned, 2001);
});

test("a full results pass resumes mid-page, without duplicating a hit", async () => {
	let current = initial();
	for (const first of [4001, 3961, 3921]) {
		const end = await scan(
			target,
			"yes",
			{ ...current, hits: [] },
			pages(() => "yes"),
			new AbortController().signal,
			(next) => {
				current = next;
			},
		);
		assert.equal(end, "hits");
		assert.equal(current.hits.length, 20);
		assert.equal(current.hits[0]?.source.entry, first);
	}
});

test("byte threshold stops additional reads even for unsearchable tool data; no tool text retained", async () => {
	let calls = 0;
	let current = initial();
	const read: ReadPage = async () => {
		calls++;
		return {
			items: [
				{
					id: 4001,
					conversationId: 23,
					kind: "pi.tool-result",
					model: [{ role: "toolResult", content: "secret" + "字".repeat(Math.ceil(limits.bytes / 3)) }],
				},
			],
			more: true,
		};
	};
	assert.equal(
		await scan(target, "secret", current, read, new AbortController().signal, (next) => {
			current = next;
		}),
		"bytes",
	);
	assert.equal(calls, 1);
	assert.deepEqual(current.hits, []);
});

test("cancellation during a request discards its reply and prevents any subsequent request", async () => {
	const abort = new AbortController();
	const read: ReadPage = async (query, signal) => {
		abort.abort();
		return pages(() => "yes")(query, signal);
	};
	assert.equal(
		await scan(target, "yes", initial(), read, abort.signal, () => assert.fail("stale progress")),
		"cancelled",
	);
});
