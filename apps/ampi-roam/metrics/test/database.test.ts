// The persisted index must survive replays, repair a lost tail and obey message time rather than feed order.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { epochOf } from "@earendil-works/pi-roam/v1";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { MetricsDatabase } from "../database.ts";
import type { MetricEvent } from "../contract.ts";

const session = ids.session("s"),
	conversation = ids.conversation("1");
const hour = 3600000,
	now = 100 * hour + 100;
const usage = { input: 100, output: 2, cacheRead: 30, cacheWrite: 4 };
function event(
	id: number,
	at: number,
	kind: MetricEvent["kind"] = "input",
): MetricEvent {
	return { entry: ids.entry(id), at: epochOf(at), kind };
}

test("late originals, duplicate batches, missing vs free usage and precise 96-hour boundaries", (t) => {
	const db = new MetricsDatabase(":memory:");
	t.after(() => db.close());
	const start = db.bookmark(session, conversation)!;
	const batch = {
		conversation,
		generation: start.generation,
		after: start.through,
		through: ids.entry(7),
		events: [
			event(1, now - 96 * hour),
			event(2, now - 96 * hour - 1),
			event(3, now + 1),
			{
				...event(4, now, "assistant"),
				addressable: true,
				usage: { ...usage, cost: 0.03 },
			},
			{ ...event(5, now, "tool"), usage: { ...usage, cost: 0 } },
			{ ...event(6, now - 1, "error"), usage },
			event(7, now - 2),
			event(7, now - 2),
		],
	};
	const cursor = db.index(session, batch, now);
	assert.deepEqual(db.index(session, batch, now), cursor);
	const result = db.timeline([session, session], now);
	assert.equal(result.truncated, false);
	assert.equal(result.buckets.length, 2);
	assert.deepEqual(result.buckets[0], {
		session,
		conversation,
		hour: now - 100,
		at: now,
		entry: 5,
		message: 4,
		events: 4,
		inputs: 1,
		assistants: 1,
		tools: 1,
		errors: 1,
		input: 300,
		output: 6,
		cacheRead: 90,
		cacheWrite: 12,
		usageCount: 3,
		costCount: 2,
		cost: 0.03,
	});
	assert.equal(result.buckets[1]?.entry, 1);
	assert.equal(db.prune(now + 1), 1);
	assert.equal(db.timeline([session], now + 1).buckets[0]?.entry, 3);
	assert.equal(db.timeline([session], now + 96 * hour + 2).buckets.length, 0);
});

test("a pre-message index keeps its cursor and totals and links only proven inputs", (t) => {
	const dir = mkdtempSync(join(tmpdir(), "ampi-metrics-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const path = join(dir, "index.sqlite");
	const old = new DatabaseSync(path);
	old.exec(`
		CREATE TABLE cursors(session TEXT, conversation TEXT, through INTEGER, generation TEXT,
			PRIMARY KEY(session,conversation));
		CREATE TABLE events(session TEXT, conversation TEXT, entry INTEGER, at INTEGER, kind TEXT,
			input INTEGER, output INTEGER, cacheRead INTEGER, cacheWrite INTEGER, cost REAL,
			PRIMARY KEY(session,conversation,entry));`);
	const generation = "00000000-0000-4000-8000-000000000001";
	old
		.prepare("INSERT INTO cursors VALUES(?,?,3,?)")
		.run(session, conversation, generation);
	const insert = old.prepare(
		"INSERT INTO events(session,conversation,entry,at,kind,output) VALUES(?,?,?,?,?,?)",
	);
	insert.run(session, conversation, 1, now - hour, "assistant", 7);
	insert.run(session, conversation, 2, now - 2, "input", null);
	insert.run(session, conversation, 3, now - 1, "assistant", 11);
	old.close();
	const db = new MetricsDatabase(path);
	try {
		assert.deepEqual(db.bookmark(session, conversation), {
			generation,
			through: 3,
		});
		assert.deepEqual(
			db
				.timeline([session], now)
				.buckets.map((b) => [b.entry, b.output, b.message]),
			[
				[3, 11, 2],
				[1, 7, undefined],
			],
		);
		db.index(
			session,
			{
				generation,
				conversation,
				after: ids.entry(3),
				through: ids.entry(5),
				events: [
					{ ...event(4, now - 2, "assistant"), addressable: true },
					event(5, now, "tool"),
				],
			},
			now,
		);
	} finally {
		db.close();
	}
	const reopened = new MetricsDatabase(path);
	t.after(() => reopened.close());
	assert.equal(reopened.timeline([session], now).buckets[0]?.message, 4);
});

test("scopes entry keys to session and origin; trim fences old writers and removal rejects late writes", (t) => {
	const db = new MetricsDatabase(":memory:");
	t.after(() => db.close());
	const other = ids.session("other");
	const generation = db.bookmark(session, conversation)!.generation;
	const batch = {
		conversation,
		generation,
		after: 0 as const,
		through: ids.entry(1),
		events: [event(1, now)],
	};
	const bookmark = db.index(session, batch, now)!;
	db.index(session, { ...batch, conversation: ids.conversation("2") }, now);
	db.index(other, batch, now);
	assert.equal(db.timeline([session, other], now).buckets.length, 3);
	const repaired = db.trim(session, { conversation, bookmark, through: 0 })!;
	assert.equal(db.index(session, batch, now), null);
	assert.equal(db.timeline([session], now).buckets.length, 1);
	assert.throws(() =>
		db.index(
			session,
			{ ...batch, generation: repaired.generation, events: [event(2, now)] },
			now,
		),
	);
	assert.equal(db.bookmark(session, conversation)?.through, 0);
	db.remove(session);
	assert.equal(
		db.index(session, { ...batch, generation: repaired.generation }, now),
		null,
	);
	assert.deepEqual(
		db.timeline([session, other], now).buckets.map((b) => b.session),
		[other],
	);
});

test("a busy origin reports partial coverage at the scan ceiling, not a complete usage total", (t) => {
	const db = new MetricsDatabase(":memory:");
	t.after(() => db.close());
	for (let start = 0; start < 600; start += 200) {
		const { generation, through: after } = db.bookmark(session, conversation)!;
		const events = Array.from({ length: 200 }, (_, i) =>
			event(start + i + 1, now),
		);
		db.index(
			session,
			{
				generation,
				conversation,
				after,
				through: ids.entry(start + 200),
				events,
			},
			now,
		);
	}
	const bounded = db.timeline(
		[
			session,
			...Array.from({ length: 63 }, (_, i) => ids.session(`other-${i}`)),
		],
		now,
	);
	assert.equal(bounded.truncated, true);
	assert.equal(bounded.errorsTruncated, true);
	assert.equal(bounded.buckets[0]?.events, 512);
	assert.equal(bounded.buckets[0]?.entry, 600);
	assert.equal(db.timeline([session], now).buckets[0]?.events, 600);
});

test("both failures link to original entries, not the later successful bucket head", (t) => {
	const db = new MetricsDatabase(":memory:");
	t.after(() => db.close());
	const { generation, through: after } = db.bookmark(session, conversation)!;
	db.index(
		session,
		{
			generation,
			conversation,
			after,
			through: ids.entry(3),
			events: [
				event(1, now - 10, "error"),
				event(2, now - 5, "error"),
				event(3, now, "assistant"),
			],
		},
		now,
	);
	const result = db.timeline([session], now);
	assert.equal(result.buckets[0]?.entry, 3);
	assert.equal(result.buckets[0]?.errors, 2);
	assert.equal(result.errorsTruncated, false);
	assert.deepEqual(result.errors, [
		{ session, conversation, entry: 2, at: now - 5 },
		{ session, conversation, entry: 1, at: now - 10 },
	]);
});

test("error cap takes newest failures across sessions without truncating totals", (t) => {
	const db = new MetricsDatabase(":memory:");
	t.after(() => db.close());
	const other = ids.session("second");
	for (const [id, offset] of [
		[session, 200],
		[other, 0],
	] as const) {
		const { generation, through: after } = db.bookmark(id, conversation)!;
		const events = Array.from({ length: 100 }, (_, i) =>
			event(i + 1, now - i - offset, "error"),
		);
		db.index(
			id,
			{ generation, conversation, after, through: ids.entry(100), events },
			now,
		);
	}
	const result = db.timeline([session, other], now);
	assert.equal(result.truncated, false);
	assert.equal(
		result.buckets.reduce((n, b) => n + b.errors, 0),
		200,
	);
	assert.equal(result.errorsTruncated, true);
	assert.equal(result.errors.length, 128);
	assert.equal(result.errors[0]?.session, other);
	assert.equal(result.errors.at(-1)?.at, now - 227);
});
