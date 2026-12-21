import "./bound.ts";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import fc from "fast-check";
import { applyOutline, outlineSince } from "../src/shared/outline-delta.ts";
import type { ThreadOutline } from "../src/shared/protocol.ts";
import { openWorkingSet } from "../src/pi/working-set-db.ts";
import { WorkingSet } from "../src/pi/working-set.ts";
import { DERIVATION_VERSION, derivedVersion, READER_VERSION, sameIndex } from "../src/pi/working-set-types.ts";
import { checkProperty } from "./property.ts";

// The `thread.outline` contract (P3, docs/current/properties.md: a derived claim exposes its derivation version) over generated Session histories. The Host derives a versioned outline of the
// branch's prompts (WorkingSet.outline); a page that holds an earlier outline names it (`known`) and gets a delta or
// the full outline (outlineSince); the page applies the reply (applyOutline). Expected values come from the contract,
// not from the code:
// - outline: `ordinal` counts the branch's visible entries; `users` are its newest 2000 prompts, each with the first
//   line of its text cut to 120 characters; `totalEntries` counts visible entries; `truncated` iff more than 2000 prompts.
// - delta law: for any held outline H and current outline O, applying the reply to H gives O.
// - a reply is a delta (carries `base`) exactly when the page names a prompt of the current derivation that O still
//   holds at the same ordinal, and then it carries only the prompts after it.
// - a delta on a base the page does not hold is "again".
// Budget: delta law 200 runs plus 2 fixed examples; Host outline 40 runs plus 1 fixed example. Both cross the window
// only in the fixed examples, which keeps the file near 2 s.

const WINDOW = 2000, FIRST_LINE = 120;
type Entry = { id: string; kind: "user" | "assistant"; text: string; hidden: boolean };
type Op =
	| { op: "prompt"; text: string } | { op: "reply" } | { op: "hidden" }
	| { op: "compact" } | { op: "branch"; keep: number } | { op: "bulk"; prompts: number };
type State = { version: string; entries: Entry[] };

// Synthetic text: a first line of letters and spaces, often longer than the 120-character cut, then maybe more lines.
const line = fc.string({ unit: fc.constantFrom("a", "b", " "), maxLength: 160, size: "max" });
const text = fc.tuple(line, fc.option(fc.tuple(fc.constantFrom("\n", "\r\n"), line))).map(([first, rest]) => rest ? first + rest[0] + rest[1] : first);
const op: fc.Arbitrary<Op> = fc.oneof(
	{ weight: 6, arbitrary: text.map((t) => ({ op: "prompt" as const, text: t })) },
	{ weight: 5, arbitrary: fc.constant({ op: "reply" as const }) },
	{ weight: 2, arbitrary: fc.constant({ op: "hidden" as const }) },
	{ weight: 2, arbitrary: fc.constant({ op: "compact" as const }) },
	{ weight: 2, arbitrary: fc.nat(40).map((keep) => ({ op: "branch" as const, keep })) },
	{ weight: 2, arbitrary: fc.integer({ min: 1, max: 30 }).map((prompts) => ({ op: "bulk" as const, prompts })) },
);
/** Generated histories stay small for speed; this fixed one crosses the window, cuts a long first line and branches. */
const crossesWindow: Op[] = [{ op: "bulk", prompts: WINDOW + 100 }, { op: "prompt", text: "x".repeat(140) + "\nignored" }, { op: "hidden" }, { op: "reply" }, { op: "compact" }, { op: "prompt", text: "y" }, { op: "branch", keep: 3 }];
const history = fc.array(op, { minLength: 1, maxLength: 8 });
/** How the page names what it holds: as the page does, from another derivation, not at all, or malformed. */
const knownKind = fc.constantFrom("page", "old-derivation", "none", "malformed");
type KnownKind = "page" | "old-derivation" | "none" | "malformed";

let ids = 0, versions = 0;
/** Every op is a change, so every state has a new version. Ids are fresh, so an id fixes its ancestry. */
function states(ops: Op[]): State[] {
	const out: State[] = [];
	let entries: Entry[] = [];
	const add = (kind: Entry["kind"], body: string, hidden = false) => entries.push({ id: `e${ids++}`, kind, text: body, hidden });
	for (const o of ops) {
		if (o.op === "prompt") add("user", o.text);
		else if (o.op === "reply") add("assistant", "answer");
		else if (o.op === "hidden") add("assistant", "", true);
		else if (o.op === "branch") entries = entries.slice(0, o.keep % (entries.length + 1));
		else if (o.op === "bulk") for (let i = 0; i < o.prompts; i++) { add("user", `bulk ${i}\nsecond line`); add("assistant", "answer"); }
		out.push({ version: derivedVersion(`${READER_VERSION}:s${versions++}`), entries: [...entries] });
	}
	return out;
}

/** The contract's outline of a state. */
function expected(state: State): ThreadOutline {
	const visible = state.entries.filter((e) => !e.hidden);
	const users = visible.flatMap((e, ordinal) => e.kind === "user" ? [{ id: e.id, ordinal, firstLine: e.text.split(/\r?\n/, 1)[0]!.slice(0, FIRST_LINE) }] : []);
	return { version: state.version, totalEntries: visible.length, truncated: users.length > WINDOW, users: users.slice(-WINDOW) };
}

/** The outline the page holds and what it names to the Host. */
function held(outline: ThreadOutline, kind: KnownKind): { held: ThreadOutline; known: unknown } {
	const last = outline.users.at(-1);
	if (kind === "none" || !last) return { held: outline, known: undefined };
	if (kind === "malformed") return { held: outline, known: { version: outline.version, lastId: last.id, lastOrdinal: String(last.ordinal) } };
	const version = kind === "old-derivation" ? outline.version.replace(/^\d+:/, `${DERIVATION_VERSION - 1}:`) : outline.version;
	return { held: { ...outline, version }, known: { version, lastId: last.id, lastOrdinal: last.ordinal } };
}

/** The delta law and the delta/full choice for one held outline and one current outline (or reply source). */
function law(h: ThreadOutline, kind: KnownKind, current: ThreadOutline, reply: (known: unknown) => ReturnType<typeof outlineSince>) {
	const { held: page, known } = held(h, kind);
	const r = reply(known);
	assert.deepEqual(applyOutline(page, r), current, "the page's outline after the reply equals the Host's");
	const last = h.users.at(-1);
	const delta = kind === "page" && last !== undefined && current.users.some((u) => u.id === last.id && u.ordinal === last.ordinal);
	assert.equal(r.base, delta ? page.version : undefined, delta ? "a delta builds on the held version" : "a full reply carries no base");
	if (delta) assert.deepEqual(r.users, current.users.filter((u) => u.ordinal > last!.ordinal), "a delta carries only the prompts after the held one");
	// A delta on a base the page does not hold is unusable; on the held base it is applied (above).
	assert.equal(applyOutline({ ...page, version: page.version + "-other" }, { ...current, users: [], base: page.version }), "again");
	assert.equal(applyOutline(undefined, { ...current, users: [], base: page.version }), "again");
}

test("P3 outline delta law: any held outline plus the Host's reply equals the current outline", async () => {
	await checkProperty(fc.property(history, fc.nat(), fc.nat(), knownKind, (ops, a, b, kind) => {
		const all = states(ops).map(expected);
		const h = all[a % all.length]!, current = all[b % all.length]!;
		law(h, kind as KnownKind, current, (known) => outlineSince(current, known, sameIndex));
	}), { numRuns: 200, examples: [[crossesWindow, 0, 4, "page"], [crossesWindow, 1, 5, "page"]] });
});

test("P3 Host outline: the indexed branch gives the contract's outline, reused per version, and every earlier outline catches up", async (t) => {
	const dir = mkdtempSync(join(tmpdir(), "ampi-outline-property-"));
	const db = openWorkingSet(dir);
	const store = new WorkingSet("fixture", dir); await store.ready;
	t.after(async () => { await store.close(); db.close(); rmSync(dir, { recursive: true, force: true }); });
	const session = db.prepare("INSERT OR REPLACE INTO sessions VALUES (?,?)");
	const put = db.prepare("INSERT INTO entries(path,id,position,ui,feature,native_meta,totalchars,rarechars,kinds) VALUES (?,?,?,?,?,?,?,?,?)");
	let paths = 0;
	/** Index `state` as the Session at `path`: the derive worker's rows, written directly. */
	const index = (path: string, state: State) => {
		db.exec("BEGIN");
		db.prepare("DELETE FROM entries WHERE path=?").run(path);
		state.entries.forEach((e, position) => put.run(path, e.id, position, e.hidden ? "null" : JSON.stringify({ kind: e.kind, text: e.text }), "{}", "{}", 0, 0, "{}"));
		session.run(path, JSON.stringify({ version: state.version }));
		db.exec("COMMIT");
	};
	await checkProperty(fc.property(history, knownKind, (ops, kind) => {
		const path = `thread-${paths++}`;
		const seen: ThreadOutline[] = [];
		for (const state of states(ops)) {
			index(path, state);
			const outline = store.outline(path);
			assert.deepEqual(outline, expected(state), "the Host's outline is the contract's outline of the indexed branch");
			assert.equal(store.outline(path), outline, "the same version reuses the compact outline");
			seen.push(outline);
			for (const h of seen) law(h, kind as KnownKind, outline, (known) => store.outline(path, known));
		}
	}), { numRuns: 40, examples: [[crossesWindow, "page"]] });
});
