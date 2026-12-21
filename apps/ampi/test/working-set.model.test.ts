import "./bound.ts";
import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import fc from "fast-check";
import { deriveQueue, trackDerive } from "../src/pi/derive-queue.ts";
import { WorkingSet } from "../src/pi/working-set.ts";
import type { Source } from "../src/pi/working-set-types.ts";
import { checkProperty } from "./property.ts";

// Model tests of the hub's working set and its derive queue, in-process. The working set runs its real derive Worker
// thread and SQLite store; the test generates the interleavings that the hub produces with appends, derives, reads,
// held cursors and reopens, and checks them against a sequential reference: the Session's complete lines.
// Invariants:
//   drain      once every derive has settled and a last derive ran, the saved head and its page equal the reference;
//   fresh      a read connection without a held cursor never reads behind a derive that has resolved;
//   repair     with a held cursor, one reopen brings the read up to the resolved derive (the hub's #checkRead);
//   monotonic  a read never shows fewer entries than one already shown (append-only source);
//   one version a page and a cached tail window carry their head's version, and the tail equals that version's page;
//   queue      the derive queue's pending count equals the derives in flight, and it counts every settled one.
// The example proofs through a hub and a Host (pi-stale-read, pi-ingestion) stay: they prove the hub's wiring.

const line = (o: unknown) => JSON.stringify(o) + "\n";
const record = (n: number) => line({ type: "message", id: `e${n}`, parentId: n ? `e${n - 1}` : null, timestamp: new Date(1_770_000_000_000 + n * 1000).toISOString(), message: { role: n % 2 ? "assistant" : "user", content: [{ type: "text", text: `prose ${n}` }], ...(n % 2 ? { stopReason: "stop", usage: { input: 20, output: 10, cost: { total: 0.1 } } } : {}) } });

type Step =
	| { k: "append"; n: number }
	| { k: "partial" }
	| { k: "refresh"; urgent: boolean }
	| { k: "settle" }
	| { k: "pin" } | { k: "unpin" }
	| { k: "read" }
	| { k: "tail"; live: boolean }
	| { k: "reopen" };

const stepArb: fc.Arbitrary<Step> = fc.oneof(
	{ arbitrary: fc.integer({ min: 1, max: 4 }).map((n) => ({ k: "append", n }) as Step), weight: 4 },
	{ arbitrary: fc.constant({ k: "partial" } as Step), weight: 1 },
	{ arbitrary: fc.boolean().map((urgent) => ({ k: "refresh", urgent }) as Step), weight: 4 },
	{ arbitrary: fc.constant({ k: "settle" } as Step), weight: 4 },
	{ arbitrary: fc.constant({ k: "pin" } as Step), weight: 3 },
	{ arbitrary: fc.constant({ k: "unpin" } as Step), weight: 1 },
	{ arbitrary: fc.constant({ k: "read" } as Step), weight: 3 },
	{ arbitrary: fc.boolean().map((live) => ({ k: "tail", live }) as Step), weight: 2 },
	{ arbitrary: fc.constant({ k: "reopen" } as Step), weight: 1 },
);

const turn = () => new Promise<void>((resolve) => setImmediate(resolve));
let cases = 0;

async function simulate(root: string, steps: Step[]): Promise<string[]> {
	const dir = mkdtempSync(join(root, "case-"));
	const source: Source = { host: "model", cacheDir: join(dir, "cache"), path: "/synthetic/session.jsonl", file: join(dir, "copy.jsonl") };
	mkdirSync(source.cacheDir);
	writeFileSync(source.file, line({ type: "session", id: `model-${++cases}`, cwd: "/synthetic", timestamp: "2026-01-01T00:00:00Z" }));
	const store = new WorkingSet(source.host, source.cacheDir), trace: string[] = [];
	let complete = 0, partial: string | undefined, shown = 0, committed = -1, pin: Iterator<unknown> | undefined;
	const inFlight = new Set<Promise<unknown>>(), queue0 = deriveQueue();
	let started = 0, settled = 0;
	const ids = (count: number) => Array.from({ length: count }, (_, i) => `e${i}`);
	/** The hub's read: head and page under one snapshot, checked against the reference. */
	function read(label: string) {
		const value = store.snapshot(() => { const head = store.load(source.path); return head && { head, page: store.page(source.path, { version: head.version }) }; });
		if (!value) return undefined;
		const { head, page } = value;
		assert.equal(page.version, head.version, `one version: ${label} page and head`);
		assert.ok(head.count <= complete, `${label}: the head counts ${head.count} entries, the source holds ${complete} complete lines`);
		assert.deepEqual(page.entries.map((e) => e.id), ids(head.count).slice(-page.entries.length), `${label}: the page is the tail of the head's entries`);
		assert.equal(page.entries.length, Math.min(head.count, 400), `${label}: the page holds the head's tail window`);
		assert.ok(head.count >= shown, `monotonic: ${label} shows ${head.count} entries after ${shown} were shown`);
		shown = head.count;
		return head;
	}
	try {
		for (const step of steps) {
			if (step.k === "append") {
				let bytes = "";
				for (let i = 0; i < step.n; i++) bytes += record(complete + i);
				// A partial line written earlier is the first bytes of the next record.
				if (partial !== undefined) bytes = bytes.slice(partial.length), partial = undefined;
				appendFileSync(source.file, bytes); complete += step.n;
			}
			if (step.k === "partial" && partial === undefined) { partial = record(complete).slice(0, 40); appendFileSync(source.file, partial); }
			if (step.k === "refresh") {
				started++;
				const job = store.refresh(source, undefined, step.urgent).then((data) => { if (data) committed = Math.max(committed, data.count); trace.push(`derived ${data?.count}`); }).finally(() => { settled++; inFlight.delete(job); });
				inFlight.add(job);
				if (step.urgent) store.urgent(source);
			}
			if (step.k === "settle" && inFlight.size) await inFlight.values().next().value;
			if (step.k === "pin" && !pin && store.db) { trace.push("pinned"); // An abandoned cursor (the incident: an unreset traced cursor). The schema has several rows, so the cursor stays open.
				pin = store.db.prepare("SELECT name FROM sqlite_master").iterate(); assert.equal(pin.next().done, false); }
			if (step.k === "unpin" && pin) { pin.return?.(); pin = undefined; }
			if (step.k === "read") read("read");
			if (step.k === "tail") {
				const head = store.load(source.path);
				if (head) {
					const window = store.tail(source, head, step.live);
					assert.equal(window.version, head.version, "one version: the tail window carries its head's version");
					assert.deepEqual(window, store.page(source.path, { version: head.version }), "one version: the cached tail equals its version's page");
				}
			}
			if (step.k === "reopen") { store.reopen(); pin = undefined; }
			await turn();
			// The derive queue counts exactly the derives in flight, and every settled one.
			assert.equal(deriveQueue().pending - queue0.pending, started - settled, "queue: pending equals the derives in flight");
			assert.equal(deriveQueue().done - queue0.done, settled, "queue: done counts every settled derive");
			// After a derive resolves, a read either sees its head (fresh) or, under a held cursor, one reopen repairs it.
			const head = store.load(source.path);
			if ((head?.count ?? -1) < committed) {
				assert.ok(pin, `fresh: the read shows ${head?.count ?? "no head"} entries without a held cursor after a derive committed ${committed}`);
				store.reopen(); pin = undefined; trace.push("reopened");
				assert.ok((store.load(source.path)?.count ?? -1) >= committed, `repair: one reopen leaves the read at ${store.load(source.path)?.count} entries, behind the committed ${committed}`);
			}
			if (committed >= 0) read("after a derive");
		}
		// Drain: every derive settles, a last derive reads the whole source, and the head equals the reference.
		pin?.return?.(); pin = undefined;
		await Promise.all(inFlight);
		const last = await store.refresh(source);
		assert.equal(last?.count, complete, "drain: the last derive counts every complete line");
		assert.equal(read("drain")?.count, complete, "drain: the saved head counts every complete line");
		const queue = deriveQueue();
		assert.equal(queue.pending, queue0.pending, "queue: drained");
		assert.equal(queue.done - queue0.done, started + 1, "queue: every derive counted once");
		if (!queue.pending) assert.ok(queue.drainedAt !== null && queue.drainedAt >= (queue0.drainedAt ?? 0), "queue: a drain time after the drain");
		return trace;
	} finally {
		pin?.return?.();
		await Promise.allSettled(inFlight);
		await store.close();
		rmSync(dir, { recursive: true, force: true });
	}
}

test("working set model: drain, fresh, repair, monotonic, one version and queue hold over generated interleavings with the real derive Worker", async (t) => {
	const root = mkdtempSync(join(tmpdir(), "ampi-working-set-model-"));
	// An anchor store keeps the shared derive Worker alive across cases, as the hub's long-lived store does.
	mkdirSync(join(root, "anchor"));
	const anchor = new WorkingSet("anchor", join(root, "anchor"));
	t.after(async () => { await anchor.close(); rmSync(root, { recursive: true, force: true }); });
	await anchor.ready;
	const seen = new Map<string, number>();
	await checkProperty(fc.asyncProperty(fc.array(stepArb, { maxLength: 30, size: "max" }), async (steps) => {
		for (const entry of await simulate(root, steps)) { const kind = entry.split(" ")[0]!; seen.set(kind, (seen.get(kind) ?? 0) + 1); }
	}), { numRuns: 80 });
	if (process.env.AMPI_MODEL_STATS) console.log(Object.fromEntries(seen));
	// The runs reached the stale-read repair and many derives; a weak generator fails here, not silently.
	assert.ok((seen.get("derived") ?? 0) >= 100, `derives: ${seen.get("derived")}`);
	assert.ok((seen.get("reopened") ?? 0) >= 5, `stale reads repaired: ${seen.get("reopened") ?? 0}`);
});

// The derive queue alone (src/pi/derive-queue.ts), against a counter model: jobs that resolve, reject, or throw before
// they return a promise, settled in any order.
test("derive queue model: pending, done and the drain time follow any order of job starts and settles", async () => {
	type Op = { k: "start"; how: "resolve" | "reject" | "throw" } | { k: "settle"; pick: number };
	const op: fc.Arbitrary<Op> = fc.oneof(fc.constantFrom("resolve", "reject", "throw").map((how) => ({ k: "start", how }) as Op), fc.nat(7).map((pick) => ({ k: "settle", pick }) as Op));
	await checkProperty(fc.asyncProperty(fc.array(op, { maxLength: 30 }), async (ops) => {
		const base = deriveQueue(), open: { settle: () => void; done: Promise<unknown> }[] = [];
		let done = 0, lastSettle = -1;
		const check = (label: string) => {
			const q = deriveQueue();
			assert.equal(q.pending - base.pending, open.length, `${label}: pending`);
			assert.equal(q.done - base.done, done, `${label}: done`);
			if (q.pending) assert.equal(q.drainedAt, null, `${label}: no drain time while jobs run`);
			else if (lastSettle >= 0) assert.ok(q.drainedAt !== null && q.drainedAt >= lastSettle, `${label}: the drain time is the last settle`);
		};
		for (const step of ops) {
			if (step.k === "start" && step.how === "throw") {
				const before = Date.now();
				await trackDerive(() => { throw new Error("stopped"); }).catch(() => {});
				done++; lastSettle = before;
			} else if (step.k === "start") {
				let settle!: () => void;
				const job = new Promise<void>((resolve, reject) => { settle = step.how === "resolve" ? resolve : () => reject(new Error("unreadable Session")); });
				const tracked = trackDerive(() => job).catch(() => {});
				open.push({ settle, done: tracked });
			} else if (open.length) {
				const [job] = open.splice(step.pick % open.length, 1);
				const before = Date.now();
				job!.settle(); await job!.done; done++; lastSettle = before;
			}
			check(`after ${step.k}`);
		}
		for (const job of open.splice(0)) { job.settle(); await job.done; done++; }
		check("after the drain");
	}), { numRuns: 2000 });
});
