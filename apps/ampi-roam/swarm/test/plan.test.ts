// The ledger's rules without a runtime: a few examples, then any sequence of writes by any agents.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Change } from "../contract.ts";
import { finished, type Member, type Party, type Plan, plan, resolveSwarm, type Rows, swarmOf, waitsFor } from "../ledger.ts";
import { type Choice, seeded } from "./seeds.ts";

const api: Member = { conversation: "c1", name: "audit/api", ledger: true };
const web: Member = { conversation: "c2", name: "audit/web", ledger: true };
const mute: Member = { conversation: "c3", name: "audit/mute", ledger: false };
const main: Member = { conversation: "c0", name: "main", ledger: true };
const members = [api, web, mute, main];

/** A ledger that keeps what was accepted. */
class Book {
	rows: Rows = {};
	ask(by: Party, ...changes: Change[]) { return plan(this.rows, changes, by, main, members, 1); }
	write(by: Party, ...changes: Change[]): Plan {
		const result = this.ask(by, ...changes);
		assert.equal(result.status, "ok", JSON.stringify(result));
		this.rows = (result as Plan).rows;
		return result as Plan;
	}
	refused(by: Party, code: string, ...changes: Change[]) {
		const before = structuredClone(this.rows);
		const result = this.ask(by, ...changes);
		assert.equal(result.status === "refused" && result.code, code, JSON.stringify(result));
		assert.deepEqual(this.rows, before, "a refused write changes nothing");
	}
}
const told = (accepted: Plan) => Object.fromEntries(accepted.tell);

test("a prefix with a slash and a plain name never share a swarm", () => {
	assert.deepEqual(["audit/api", "audit/x/y", "docs", "/odd"].map(swarmOf), ["audit/", "audit/", "docs", "/odd"]);
	assert.equal(resolveSwarm("audit", () => false), "audit/");
	assert.equal(resolveSwarm("docs", (id) => id === "docs"), "docs");
	assert.equal(resolveSwarm("audit/api", () => false), "audit/");
});

test("a write that cannot hold is refused whole", () => {
	const book = new Book();
	book.write(main, { key: "a", goal: "A" }, { key: "b", goal: "B", needs: ["a"] });
	book.refused(api, "schema", { key: "a", version: 1, note: "x" }, { key: "c" });
	book.refused(api, "schema", { key: "c", goal: "x" }, { key: "c", goal: "y" });
	book.refused(api, "schema", { key: "c", goal: "x", needs: ["nowhere"] });
	book.refused(api, "schema", { key: "a", version: 1, needs: ["b"] });
	book.refused(api, "schema", { key: "c", goal: "x", needs: ["c"] });
	book.refused(main, "schema", { key: "a", version: 1, remove: true });
	book.refused(main, "owner", { key: "a", version: 1, owner: "docs" });
	book.refused(main, "owner", { key: "a", version: 1, owner: "audit/mute" });
	book.refused(main, "version", { key: "zz", version: 1, note: "x" });
});

test("needs may form a chain of any length, in any order, but never a circle", () => {
	const chain = (length: number): Change[] => Array.from({ length }, (_, at) => ({ key: `k${at}`, goal: "G", ...(at + 1 < length ? { needs: [`k${at + 1}`] } : {}) }));
	const book = new Book();
	book.write(main, ...chain(20_000));
	book.write(main, { key: "k0", version: 1, note: "x" });
	const closed = book.ask(main, { key: "k19999", version: 1, needs: ["k19990"] });
	assert.match(closed.status === "refused" ? closed.reason : "", /^k1999\d would need itself/, "a row on the circle is named, not one that waits for it");
});

test("a question reaches its owner and its answer whoever asked; main hears of trouble, not of every end", () => {
	const book = new Book();
	assert.deepEqual(told(book.write(api, { key: "q", goal: "Which port?", owner: "audit/web" })), { c2: ["q"] });
	assert.deepEqual(told(book.write(web, { key: "q", version: 1, state: "doing" })), {});
	assert.deepEqual(told(book.write(web, { key: "q", version: 2, state: "done", note: "8080" })), { c1: ["q"] });
	assert.deepEqual(told(book.write(main, { key: "q", version: 3, owner: "audit/api", state: "open" })), { c1: ["q"], c2: ["q"] });
	assert.deepEqual(told(book.write(api, { key: "q", version: 4, state: "blocked", note: "No access" })), { c0: ["q"] });
	book.write(main, { key: "m", goal: "M", owner: "audit/web" });
	assert.deepEqual(told(book.write(web, { key: "m", version: 1, state: "done" })), {});
	assert.deepEqual(told(book.write(main, { key: "gone", goal: "G" })), {});
	assert.deepEqual(told(book.write(web, { key: "gone", version: 1, remove: true })), { c0: ["gone"] }, "whoever asked for work hears that it is no more");
	assert.deepEqual(told(book.write(web, { key: "ask", goal: "May I?", owner: "main" })), { c0: ["ask"] });
});

test("a row is delivered when the last row it needs is done, also to the agent that finished it", () => {
	const book = new Book();
	const first = book.write(main,
		{ key: "parse", goal: "P", owner: "audit/api" }, { key: "check", goal: "C", owner: "audit/web" },
		{ key: "report", goal: "R", owner: "audit/web", needs: ["parse", "check"] });
	assert.deepEqual(told(first), { c1: ["parse"], c2: ["check"] });
	assert.deepEqual(told(book.write(api, { key: "parse", version: 1, state: "failed", note: "x" })), { c0: ["parse"] });
	assert.deepEqual(book.write(api, { key: "parse", version: 2, state: "done" }).ready, []);
	const last = book.write(web, { key: "check", version: 1, state: "done" });
	assert.deepEqual([last.ready, told(last)], [["report"], { c2: ["report"] }]);
	book.write(web, { key: "report", version: 1, state: "doing" });
	assert.deepEqual(told(book.write(main, { key: "parse", version: 3, state: "open" })), { c1: ["parse"], c2: ["report"] }, "work under way hears that a need reopened");
});

test("a new agent under an archived one's name does not get its rows", () => {
	const book = new Book();
	book.write(api, { key: "a", goal: "Check a", state: "doing" });
	const heir = { ...api, conversation: "c9" };
	const result = plan(book.rows, [{ key: "a", version: 1, note: "x" }], main, main, [heir, web, main], 1);
	assert.equal(result.status === "ok" && result.tell.size, 0);
});

// Model: what each agent has seen, from its own writes and from deliveries alone.
const keys = ["a", "b", "c", "d", "e"];
const anyChange = (choice: Choice) => ({
	key: choice.of(keys), stale: choice.once(10), remove: choice.once(10),
	goal: choice.of([undefined, "x", "y"]),
	owner: choice.of([undefined, undefined, null, "audit/api", "audit/web", "main"]),
	state: choice.of([undefined, "open", "doing", "blocked", "done", "done", "failed"]),
	needs: choice.once(3) ? keys.filter(() => choice.once(3)) : undefined,
});

test("after any writes, everyone knows every row that concerns them, and the graph can always be worked off", async () => {
	let accepted = 0, released = 0;
	await seeded(3000, (choice) => {
		const book = new Book();
		const seen = new Map(members.map(({ conversation }) => [conversation, new Map<string, number>()]));
		const removed = new Map<string, number>();
		for (let writes = 20 + choice.to(40); writes > 0; writes--) {
			const by = choice.of([api, web, main]), changes = choice.once(2) ? [anyChange(choice)] : [anyChange(choice), anyChange(choice)];
			const before = structuredClone(book.rows);
			const input = changes.map(({ key, stale, goal, owner, state, needs, remove }): Change => {
				const row = book.rows[key];
				const version = row === undefined ? undefined : stale ? row.version + 1 : row.version;
				return JSON.parse(JSON.stringify(remove && row ? { key, version, remove } : { key, version, goal: goal ?? (row ? undefined : "new"), owner, state, needs: needs?.filter((need) => book.rows[need] !== undefined) }));
			});
			const result = book.ask(by, ...input);
			assert.deepEqual(book.rows, before, "asking changes nothing");
			if (changes[0].stale && before[changes[0].key]) assert.ok(result.status === "refused" && result.code === "version" && result.row, "a write from another version is refused with the row as it is");
			if (result.status === "refused") continue;
			accepted++;
			released += result.ready.length;
			book.rows = structuredClone(result.rows);
			const { rows } = book;
			for (const { key } of input) {
				if (rows[key]) {
					assert.equal(rows[key].version, (before[key]?.version ?? 0) + 1);
					seen.get(by.conversation)!.set(key, rows[key].version);
				} else removed.set(key, before[key].version);
			}
			for (const [to, about] of result.tell) {
				assert.equal(new Set(about).size, about.length, "one delivery names a row once");
				for (const key of about) seen.get(to)!.set(key, rows[key]?.version ?? -1);
			}
			for (const [key, row] of Object.entries(rows)) {
				const waits = waitsFor(rows, row).length > 0;
				if (row.owner && !(waits && row.state === "open"))
					assert.equal(seen.get(row.owner.conversation)!.get(key), row.version, `${row.owner.name} knows ${key} as it is`);
				if (row.state === "blocked" || row.state === "failed")
					assert.ok(row.updatedBy.name === "main" || seen.get("c0")!.has(key), `main knows of ${key}`);
				if ((row.state === "blocked" || finished(row.state)) && row.createdBy.name !== "main")
					assert.ok(seen.get(row.createdBy.conversation)!.has(key), `whoever asked for ${key} knows`);
			}
			// A graph with unfinished rows always has one that nothing holds back but unfinished work before it.
			const open = Object.keys(rows).filter((key) => rows[key].state !== "done");
			if (open.length > 0) assert.ok(open.some((key) => waitsFor(rows, rows[key]).length === 0), "no circle");
		}
	});
	if (process.env.SWARM_SEED === undefined) assert.ok(accepted > 5000 && released > 100, `the runs reach what they check: ${accepted} accepted, ${released} released`);
});
