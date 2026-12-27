// Independent proof of the reach page builder. Purpose: a reader must be able to cite, continue and trust every page.
// Fixtures are written here as plain committed entries; the native read is emulated from AgentConversation's contract
// (inclusive bounds, at most 100, oldest first for either order). Nothing here imports the implementation's helpers
// except the function under test and its published limits.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { SessionId } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import type { EntriesPage, EntriesQuery } from "@earendil-works/pi-roam/v1/sessions";
import type { EntryRecord } from "@earendil-works/pi-roam/v1/web";
import { LIMITS, type Row, type Window } from "../contract.ts";
import { page } from "../read.ts";

const target = { session: "01a00000-0000-7000-8000-000000000001" as SessionId, conversation: "7" as ConversationKey };
type Fixture = { id: number; conversationId: number; kind: string; model?: unknown[]; data?: unknown };
const entry = (value: Fixture) => value as unknown as EntryRecord;
const stamp = (id: number) => 1_700_000_000_000 + id;
const person = (id: number, text: string, conversationId = 7) => entry({
	id, conversationId, kind: "pi.user", model: [{ role: "user", content: [{ type: "text", text }], timestamp: stamp(id) }],
});
const said = (id: number, text: string, conversationId = 7) => entry({
	id, conversationId, kind: "pi.assistant",
	model: [{ role: "assistant", content: [{ type: "text", text }], stopReason: "stop", timestamp: stamp(id) }],
});
const calls = (id: number, list: { id: string; name: string; arguments: unknown }[], conversationId = 7) => entry({
	id, conversationId, kind: "pi.assistant",
	model: [{ role: "assistant", content: list.map(call => ({ type: "toolCall", ...call })), stopReason: "toolUse", timestamp: stamp(id) }],
});
const result = (id: number, callId: string, name: string, text: string, isError: boolean, conversationId = 7) => entry({
	id, conversationId, kind: "pi.tool-result",
	model: [{ role: "toolResult", toolCallId: callId, toolName: name, content: [{ type: "text", text }], isError, timestamp: stamp(id) }],
});
const marker = (id: number) => entry({ id, conversationId: 7, kind: "pi.system", model: [{ role: "system", content: "" }] });

/** The native read as its contract states it; counts calls and refuses a query outside the contract. */
function store(entries: readonly EntryRecord[]) {
	const queries: EntriesQuery[] = [];
	const read = async (query: EntriesQuery): Promise<EntriesPage> => {
		queries.push(query);
		assert.ok(Number.isInteger(query.limit) && query.limit >= 1 && query.limit <= 100, "native limit is 1..100");
		const inside = entries.filter(e => (query.minEntry === undefined || e.id >= query.minEntry) && (query.maxEntry === undefined || e.id <= query.maxEntry));
		const items = query.order === "descending" ? inside.slice(-query.limit) : inside.slice(0, query.limit);
		return { items: [...items], more: inside.length > items.length };
	};
	return { read, queries };
}
const bytes = (rows: readonly Row[]) => Buffer.byteLength(JSON.stringify(rows), "utf8");
const MARK = /\n… \[clipped: showing (\d+) of (\d+) chars\]$/;

/** Reads every page with the returned cursor and checks the invariants each page owes its reader. */
async function all(entries: readonly EntryRecord[], view: "rarebit" | "log" | "tools", limit: number) {
	const { read } = store(entries);
	const pages: Window[] = [];
	let before: number | undefined, calls: number | undefined;
	for (let guard = 0; guard < 500; guard++) {
		const window = await page(target, view, limit, before, read, calls);
		pages.push(window);
		assert.ok(window.rows.length <= limit, `limit ${limit} returned ${window.rows.length} rows`);
		assert.ok(bytes(window.rows) <= LIMITS.bytes, `page of ${bytes(window.rows)} bytes exceeds the cap`);
		assert.equal(window.truncated, window.stop === "bytes");
		assert.equal(window.more, window.before !== undefined, "a cursor exists exactly when more exists");
		const ids = window.rows.map(row => row.entry);
		assert.deepEqual(ids, [...ids].sort((a, b) => a - b), "rows are oldest first");
		if (before !== undefined) assert.ok(ids.every(id => id < before!), "the cursor is an exclusive upper bound");
		if (window.calls !== undefined) assert.ok(window.more && window.calls >= 1, "unread rows of one entry imply a cursor");
		for (const row of window.rows) {
			const cut = MARK.exec(row.text);
			assert.equal(row.clipped, cut !== null, "the flag and the visible mark travel together");
			if (cut) assert.ok(Number(cut[1]) < Number(cut[2]));
		}
		if (!window.more) return pages;
		// Progress is an older entry, or fewer unread rows of the same entry.
		assert.ok(before === undefined || window.before! < before || (window.before === before && (window.calls ?? 0) < (calls ?? Infinity)), "the cursor must advance");
		before = window.before;
		calls = window.calls;
	}
	assert.fail("paging did not end");
}
const flat = (pages: readonly Window[]) => [...pages].reverse().flatMap(window => window.rows);

test("log pages cite every entry once with its origin, including entries a fork inherited", async () => {
	// Entries 1-3 were written by conversation 1 and inherited by fork 7.
	const entries = [
		person(1, "parent question", 1), calls(2, [{ id: "c1", name: "bash", arguments: { command: "ls" } }], 1),
		result(3, "c1", "bash", "file.txt", false, 1), marker(4), person(5, "fork question"), said(6, "fork answer"),
		...Array.from({ length: 30 }, (_, i) => said(7 + i, `line ${i}`)),
	];
	const pages = await all(entries, "log", 7);
	const rows = flat(pages);
	assert.deepEqual(rows.map(row => row.entry), entries.map(e => e.id));
	assert.deepEqual(rows.slice(0, 6).map(row => row.origin), ["1", "1", "1", "7", "7", "7"]);
	assert.ok(pages.every(window => window.rows.length <= 7));
	assert.equal(pages[0]!.stop, "limit");
	assert.equal(pages.at(-1)!.stop, "start");
	assert.deepEqual(rows.slice(0, 6).map(row => [row.kind, row.role, row.text, row.time]), [
		["pi.user", "user", "parent question", stamp(1)], ["pi.assistant", undefined, "", stamp(2)],
		["pi.tool-result", undefined, "file.txt", stamp(3)], ["pi.system", undefined, "", null],
		["pi.user", "user", "fork question", stamp(5)], ["pi.assistant", "assistant", "fork answer", stamp(6)],
	]);
	assert.equal(rows[0]!.author, "unattributed");
	assert.deepEqual([rows[2]!.part, rows[2]!.tool, rows[2]!.callId, rows[2]!.error], ["result", "bash", "c1", false]);
});

test("tools view pairs calls with results, keeps the error flag and marks clipped arguments and output", async () => {
	const long = "x".repeat(LIMITS.single + 5000);
	const entries = [
		person(1, "do it"),
		calls(2, [{ id: "a", name: "bash", arguments: { command: "make" } }, { id: "b", name: "read", arguments: { path: long } }]),
		result(3, "a", "bash", "exit 2: failed", true), result(4, "b", "read", long, false), said(5, "done"),
	];
	const rows = flat(await all(entries, "tools", 100));
	assert.deepEqual(rows.map(row => [row.entry, row.part, row.tool, row.callId, row.error]), [
		[2, "call", "bash", "a", undefined], [2, "call", "read", "b", undefined],
		[3, "result", "bash", "a", true], [4, "result", "read", "b", false],
	]);
	assert.equal(rows[0]!.text, JSON.stringify({ command: "make" }));
	assert.equal(rows[2]!.text, "exit 2: failed");
	for (const index of [1, 3]) {
		const row = rows[index]!;
		assert.equal(row.clipped, true);
		const cut = MARK.exec(row.text)!;
		assert.ok(Number(cut[1]) <= LIMITS.clip.tools, "a 100-row page clips at the view's width");
		assert.ok(Number(cut[2]) >= long.length, "the mark states the original length");
		assert.ok(row.text.startsWith(index === 1 ? '{"path":"xxx' : "xxx"));
	}
	// A reader that wants one entry whole asks for limit 1 and gets the larger single-row budget.
	const { read } = store(entries);
	const one = await page(target, "tools", 1, 5, read);
	assert.deepEqual(one.rows.map(row => row.entry), [4]);
	assert.equal(Number(MARK.exec(one.rows[0]!.text)![1]), LIMITS.single);
	assert.equal(one.before, 4);
});

test("an entry with more rows than the limit is split without loss and a page never exceeds its limit", async () => {
	const many = Array.from({ length: 5 }, (_, i) => ({ id: `c${i}`, name: "bash", arguments: { i } }));
	const entries = [person(1, "go"), calls(2, many), ...many.map((call, i) => result(3 + i, call.id, "bash", `out ${i}`, false))];
	const expected = [...many.map(call => `call:${call.id}`), ...many.map(call => `result:${call.id}`)];
	for (const limit of [1, 2, 3, 4, 5, 7]) {
		const rows = flat(await all(entries, "tools", limit));
		assert.deepEqual(rows.map(row => `${row.part}:${row.callId}`), expected, `limit ${limit} loses or repeats a row`);
	}
	// The split is explicit: the page says how many rows of the entry remain and keeps the entry under the cursor.
	const { read } = store(entries);
	const part = await page(target, "tools", 3, 3, read);
	assert.deepEqual(part.rows.map(row => row.callId), ["c2", "c3", "c4"]);
	assert.deepEqual([part.stop, part.more, part.before, part.calls], ["limit", true, 3, 2]);
});

test("rarebit keeps what people and the agent said and continues through sparse history without skipping", async () => {
	const author = (kind: string, name: string) => ({ author: { kind, name, ...(kind === "agent" ? { session: "s" } : { person: "p" }) }, said: [{ type: "text", text: "" }] });
	const input = (id: number, kind: string, text: string) => entry({
		id, conversationId: 7, kind: "pi.harness.input", data: author(kind, kind === "agent" ? "Keeper A · Main" : "Owner"),
		model: [{ role: "user", content: [{ type: "text", text: `<sender/>` }, { type: "text", text }], timestamp: stamp(id) }],
	});
	const noise = (from: number, count: number) => Array.from({ length: count }, (_, i) =>
		i % 2 ? result(from + i, `n${from + i - 1}`, "bash", "ok", false) : calls(from + i, [{ id: `n${from + i}`, name: "bash", arguments: {} }]));
	const entries = [
		person(1, "first ask"), said(2, "first answer"), ...noise(3, 620), input(623, "agent", "relayed by another agent"),
		input(624, "person", "owner ask"), said(625, "second answer"), marker(626),
	];
	const { read, queries } = store(entries);
	const newest = await page(target, "rarebit", 100, undefined, read);
	// Five native pages hold 500 entries: the two newest messages are found, the scan bound stops the page honestly.
	assert.equal(queries.length, LIMITS.scanPages);
	assert.equal(newest.stop, "scan");
	assert.equal(newest.more, true);
	assert.equal(newest.truncated, false);
	assert.equal(newest.scanned, LIMITS.scanPages * LIMITS.pageSize);
	// Another agent's message is part of what was said to this agent: shown under its own role, never as a person's.
	assert.deepEqual(newest.rows.map(row => [row.entry, row.role, row.author]), [[623, "agent", "agent"], [624, "user", "person"], [625, "assistant", undefined]]);
	assert.ok(newest.rows[0]!.text.endsWith("relayed by another agent"));
	assert.ok(newest.rows[1]!.text.endsWith("owner ask"));
	const rows = flat(await all(entries, "rarebit", 100));
	assert.deepEqual(rows.map(row => row.entry), [1, 2, 623, 624, 625], "tool traffic and markers are not rarebit rows; an agent's message is");
	const logged = flat(await all(entries, "log", 100)).find(row => row.entry === 623)!;
	assert.deepEqual([logged.role, logged.author], ["agent", "agent"], "log names the same role");
});

test("the byte cap ends a page early, says so and loses nothing across pages", async () => {
	// Three UTF-8 bytes per character: 100 clipped rows would be about 300 KB.
	const wide = "証".repeat(LIMITS.clip.log + 500);
	const entries = Array.from({ length: 100 }, (_, i) => said(i + 1, `${i}:${wide}`));
	const { read } = store(entries);
	const first = await page(target, "log", 100, undefined, read);
	assert.equal(first.stop, "bytes");
	assert.equal(first.truncated, true);
	assert.equal(first.more, true);
	assert.ok(first.rows.length > 0 && first.rows.length < 100);
	assert.ok(bytes(first.rows) <= LIMITS.bytes);
	assert.ok(bytes(first.rows) > LIMITS.bytes / 2, "the cap is used, not avoided");
	assert.equal(first.rows.at(-1)!.entry, 100);
	assert.equal(first.before, first.rows[0]!.entry);
	const pages = await all(entries, "log", 100);
	assert.ok(pages.length > 1);
	assert.deepEqual(flat(pages).map(row => row.entry), entries.map(e => e.id));
	assert.ok(flat(pages).every(row => row.clipped));
});

test("one oversized entry still fits the cap and is marked, at every limit", async () => {
	const huge = "🜁".repeat(200_000); // surrogate pairs, four UTF-8 bytes each
	const entries = [person(1, "small"), said(2, huge)];
	for (const limit of [1, 2, 100]) {
		const { read } = store(entries);
		const window = await page(target, "log", limit, undefined, read);
		assert.ok(bytes(window.rows) <= LIMITS.bytes);
		const row = window.rows.find(item => item.entry === 2)!;
		assert.equal(row.clipped, true);
		const cut = MARK.exec(row.text)!;
		assert.equal(Number(cut[2]), huge.length);
		const kept = row.text.slice(0, row.text.length - cut[0].length);
		assert.equal(kept.length, Number(cut[1]));
		assert.ok(!/[\ud800-\udbff]$/.test(kept), "a cut never ends inside a surrogate pair");
	}
});

test("an empty conversation and a cursor at the start answer an empty final page", async () => {
	for (const [entries, before] of [[[], undefined], [[person(1, "only")], 1]] as const) {
		const { read } = store(entries);
		const window = await page(target, "log", 10, before, read);
		assert.deepEqual([window.rows, window.more, window.before, window.stop, window.truncated], [[], false, undefined, "start", false]);
	}
});
