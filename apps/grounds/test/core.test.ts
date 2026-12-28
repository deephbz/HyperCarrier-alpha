// A change is whole or not at all, each side keeps its own, and what was erased is in no version. All of it invented.
import "../../../scripts/test/home.mjs";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import type { Change, Entry, Item } from "../contract.ts";
import { type By, brought, changed, meta, published, undone } from "../core/change.ts";
import { cleared, mentions, without } from "../core/forget.ts";
import * as history from "../core/history.ts";
import { look, starts } from "../core/look.ts";
import { sampleAt } from "../core/sample.ts";
import { type Records, Refused } from "../core/step.ts";

const folder = await mkdtemp(join(tmpdir(), "hc-grounds-"));
after(() => rm(folder, { recursive: true, force: true }));

const CHIEF: By = { chief: true, lanes: [] }, KEEPER: By = { chief: false, lanes: ["stall"] };
let minute = 0;
const now = () => ({ at: new Date(Date.UTC(2030, 0, 7, 9, minute++)).toISOString(), day: "2030-01-07" });
type Both = { facts: Records; hand: Records };
const EMPTY: Both = { facts: {}, hand: {} };
const step = (on: Both, change: Partial<Change>, by = CHIEF): Both & { keys: readonly string[]; rev: number } => {
	const out = changed(on.facts, on.hand, { why: "a test", ...change } as Change, by, now());
	return { facts: out.facts.whole(), hand: out.hand.whole(), keys: out.keys, rev: out.rev };
};
const publish = (on: Both, lane: string, entries: unknown[], by = CHIEF, taken?: { id: string; what: string }[]) => {
	const out = published(on.facts, on.hand, lane, "Counting cups", entries, taken, by, now());
	return { facts: out.facts.whole(), hand: out.hand.whole(), keys: out.keys, rev: out.rev };
};
const item = (on: Both, id: string) => on.facts[`item:${id}`] as Item & { rev: number };
const refusal = (work: () => unknown): string => {
	try {
		work();
	} catch (error) {
		assert.ok(error instanceof Refused, String(error));
		return error.message;
	}
	return assert.fail("it was taken");
};

const START = step(EMPTY, {
	areas: [{ id: "stall", name: "Tea stall", row: 0, col: 0 }, { id: "play", name: "School play", row: 0, col: 1 }],
	lanes: [{ id: "stall", name: "Tea stall", area: "stall", lead: "s1" }, { id: "play", name: "School play", area: "play" }],
	items: [
		{ id: "heater", area: "stall", kind: "project", state: "go", title: "Winter corner", next: "Compare two heaters", source: "a talk" },
		{ id: "hall", area: "play", kind: "project", state: "oth", title: "The hall", source: "a letter", due: "2030-02-01" },
	],
	rules: [{ id: "stall-first", words: "The stall comes first this winter.", raises: "stall" }],
	slots: [{ id: "craft", name: "Craft", words: "Get better at tea.", strands: [["Brewing", ["heater"]]] }],
});
const ASK = {
	id: "which", kind: "choose", title: "Which heater?", item: "heater", suggest: "Gas", hard: "Before the frost", soft: "The colour", brief: "Both were tried.", by: "2030-01-20", time: "5 minutes",
	options: [{ name: "Gas", gain: "Warm at once", cost: "Smell" }, { name: "Electric", gain: "Quiet", cost: "A cable" }],
};

describe("a change", () => {
	it("is refused whole, with every mistake", () => {
		const said = refusal(() => step(START, { items: [{ id: "heater", state: "you" }, { id: "Bad Id" }, { id: "cups", area: "moon", title: "Cups" }], happened: [{ item: "none", text: "x" }] }));
		for (const part of ["heater state", "items[1]: id is", "there is no Field", "needs source", "there is no plant"]) assert.ok(said.includes(part), `${part} in ${said}`);
		assert.equal(meta(START.facts).rev, 1);
	});

	it("says nothing new, changes nothing", () => {
		assert.deepEqual(step(START, { items: [{ id: "heater", state: "go", purpose: "" }] }).keys, []);
	});

	it("keeps what a plant said before, and logs it in words", () => {
		const next = step(START, { items: [{ id: "heater", next: "Buy one", state: "oth" }] });
		assert.deepEqual(item(next, "heater").past?.[0]?.[1], { next: "Compare two heaters", state: "go" });
		assert.equal(item(next, "heater").n, item(START, "heater").n);
		const log = Object.entries(next.facts).filter(([key]) => key.startsWith("log:")).at(-1)![1] as { change: string; rev: number };
		assert.match(log.change, /state: in progress → waiting for others/);
		assert.equal(log.rev, 2);
	});

	it("is no news as a bulk load", () => {
		const next = step(START, { import: true, items: [{ id: "cups", area: "stall", title: "Cups", source: "a list" }] });
		assert.equal(item(next, "cups").born, undefined);
		assert.equal(Object.keys(next.facts).filter((key) => key.startsWith("log:")).length, Object.keys(START.facts).filter((key) => key.startsWith("log:")).length);
	});

	it("does not undo somebody else's", () => {
		const other = step(START, { items: [{ id: "heater", next: "Ask a friend" }] });
		assert.match(refusal(() => step(other, { base: 1, items: [{ id: "heater", next: "Buy one" }] })), /changed after rev 1.*Ask a friend/s);
		assert.equal(step(other, { base: 1, items: [{ id: "hall", next: "Call again" }] }).rev, 3);
		// Adding to the story needs no fresh reading.
		assert.equal(step(other, { base: 1, happened: [{ item: "heater", text: "Saw one" }] }).rev, 3);
	});

	it("keeps the story in order, once, and corrects a line", () => {
		let on: Both = step(START, { happened: [{ item: "heater", date: "2030-01-03", text: "Asked twice" }, { item: "heater", date: "2030-01-05", text: "Tried one", ref: "a visit" }] });
		on = step(on, { happened: [{ item: "heater", date: "2030-01-05", text: "Tried one" }] });
		assert.deepEqual(item(on, "heater").story?.map(([day]) => day), ["2030-01-05", "2030-01-03"]);
		on = step(on, { happened: [{ item: "heater", date: "2030-01-03", text: "Asked once", was: "Asked twice" }] });
		assert.deepEqual(item(on, "heater").story?.map(([, text]) => text), ["Tried one", "Asked once"]);
	});

	it("puts first only what a rule of the person's raises", () => {
		assert.equal((START.facts["area:stall"] as { raised?: string }).raised, "stall-first");
		assert.equal((step(START, { drop: ["stall-first"] }).facts["area:stall"] as { raised?: string }).raised, undefined);
	});

	it("leaves nothing hanging", () => {
		const asked = publish(START, "stall", [ASK]);
		assert.match(refusal(() => step(asked, { drop: ["heater"] })), /entry stall\/which is about heater/);
		const gone = step(START, { drop: ["heater"] });
		assert.deepEqual((gone.facts.slots as { strands: unknown }[])[0]!.strands, [["Brewing", []]]);
		assert.match(refusal(() => step(START, { drop: ["stall"] })), /there is no Field stall/);
	});

	it("keeps no key or token", () => {
		assert.match(refusal(() => step(START, { items: [{ id: "heater", next: `use ghp_${"a".repeat(30)}` }] })), /key or token/);
	});

	it("answers what was poured in", () => {
		const on = { ...START, hand: { "sent:d1": { at: "2030-01-07T09:00:00Z", by: "Ann", text: "More cups!" } } };
		assert.match(refusal(() => step(on, { dump: { id: "d1", reply: "x" } }, KEEPER)), /only the chief/);
		const next = step(on, { dump: { id: "d1", reply: "Cups are a plant now" }, items: [{ id: "cups", area: "stall", title: "Cups", source: "her words" }] });
		assert.deepEqual(next.hand, {});
		// What the person wrote stands, whatever words an agent gives for it.
		assert.equal((step(on, { dump: { id: "d1", words: "I said yes", reply: "x" } }).facts["dump:d1"] as { words: string }).words, "More cups!");
		assert.deepEqual({ ...(next.facts["dump:d1"] as object), at: "" }, { at: "", words: "More cups!", reply: "Cups are a plant now" });
	});
});

describe("brought in", () => {
	const bring = (facts: Records, hand: Records = {}) => brought({ meta: { title: "", updated: "", rev: 0, chief: null } }, { "sent:first": { text: "FIRST" } }, { "area:a": { name: "A", row: 0, col: 0 }, "item:x": { area: "a", kind: "matter", state: "go", title: "X", source: "s" }, ...facts }, hand, now());
	it("keeps the words said here already", () => {
		assert.deepEqual(bring({}, { "note:n": { id: "n", plant: null, title: "t", view: "map", text: "w", at: "" }, "judge:x": { value: 1 } }).hand.whole()["sent:first"], { text: "FIRST" });
	});
	it("refuses every record the page could not draw", () => {
		const item = { area: "a", kind: "matter", state: "go", title: "X", source: "s" };
		for (const [facts, hand] of [
			[{ "item:x": { ...item, past: "zzz" } }, {}], [{ "item:x": { ...item, changed: 5 } }, {}], [{ "item:x": { ...item, n: "1" } }, {}], [{ "log:1": { at: "", change: "", why: "" } }, {}],
			[{ "dump:1": { at: "" } }, {}], [{ traces: { "2030-01-01": { a: "<img>" } } }, {}], [{ slots: [{ id: "a", name: "A", words: "w" }] }, {}], [{ slots: {} }, {}],
			[{}, { "note:1": null }], [{}, { "edit:x|title": { text: 1 } }], [{}, { "plan:p": "x" }], [{}, { "worth:x": "2" }], [{}, { "quiet:x": {} }],
		] as [Records, Records][]) assert.throws(() => bring(facts, hand), Refused, JSON.stringify([facts, hand]));
	});
});

describe("a Keeper", () => {
	it("learns nothing of other Fields from a refusal", () => {
		assert.doesNotMatch(refusal(() => step(START, { items: [{ id: "x", area: "nope", title: "X", source: "s" }] }, KEEPER)), /play/);
	});
	it("changes its own Field and no other", () => {
		assert.equal(step(START, { items: [{ id: "heater", next: "Buy one" }], areas: [{ id: "stall", line: "Cold" }] }, KEEPER).rev, 2);
		for (const change of [{ items: [{ id: "hall", next: "x" }] }, { items: [{ id: "heater", area: "play" }] }, { areas: [{ id: "stall", row: 3 }] }, { rules: [{ id: "r", words: "x" }] }, { drop: ["hall"] }, { drop: ["stall-first"] }, { happened: [{ item: "hall", text: "x" }] }, { lanes: [{ id: "play", lead: "s1" }] }])
			refusal(() => step(START, change as Partial<Change>, KEEPER));
		refusal(() => publish(START, "play", [], KEEPER));
	});

	it("reads its own Field", () => {
		const seen = look(START.facts, START.hand, {}, KEEPER) as { areas: { id: string }[] };
		assert.deepEqual(seen.areas.map(({ id }) => id), ["stall"]);
		assert.ok(!JSON.stringify([look(START.facts, {}, {}, KEEPER), look(START.facts, {}, { text: "hall" }, KEEPER), look(START.facts, {}, { ids: ["hall", "play"] }, KEEPER), look(START.facts, {}, { log: 200 }, KEEPER)]).includes("The hall"));
	});
});

describe("what is before the person", () => {
	it("names every missing part", () => {
		const said = refusal(() => publish(START, "stall", [{ id: "a", kind: "choose", title: "Which?", options: [{ name: "One" }], suggest: "Two" }, { id: "b", kind: "do", title: "Call", item: "nothing", by: "soon" }, { id: "b", kind: "found", title: "x", text: "y", source: "z", how: "w" }]));
		for (const part of ["item: what waits", "hard", "brief", "2 to 4", "no plant", "by: a day", "late", "no field how", "twice"]) assert.ok(said.includes(part), `${part} in ${said}`);
	});

	it("is news only when it tells something else", () => {
		const one = publish(START, "stall", [ASK]), at = (on: Both) => (on.facts["entry:stall/which"] as Entry).at;
		assert.equal(at(publish(one, "stall", [{ ...ASK, checked: "Tried both twice", brief: "Longer." }])), at(one));
		assert.notEqual(at(publish(one, "stall", [{ ...ASK, title: "Which one?" }])), at(one));
	});

	it("comes to the front in time, and only when it presses", () => {
		const one = (parts: Partial<Entry>, option?: string) => starts({ kind: "do", ...parts } as Entry, option === undefined ? undefined : { at: "2030-01-10T09:00:00Z", by: "Ann", option });
		assert.equal(one({}), null);
		assert.equal(one({ stalls: "The order" }), "");
		assert.equal(one({ by: "2030-01-20" }), "2030-01-13");
		assert.equal(one({ by: "2030-01-20", from: "2030-01-18" }), "2030-01-18");
		assert.equal(one({ by: "2030-01-20" }, "Remind me later"), "2030-01-12");
		assert.equal(one({ by: "2030-01-12" }, "Remind me later"), "2030-01-11");
	});

	it("goes with its answer, and is taken up in words", () => {
		const asked = { ...publish(START, "stall", [ASK]), hand: { "said:stall/which": { at: "2030-01-07T10:00:00Z", sent: "2030-01-07T10:00:00Z", by: "Ann", option: "Gas" }, "ans:stall/which": { text: "but" }, "note:n1": { id: "n1", plant: "f:stall", title: "Tea stall", view: "Map", text: "Louder", at: "", sent: "x" } } as Records };
		assert.deepEqual((look(asked.facts, asked.hand, {}, KEEPER) as { inbox: { answers: unknown[]; notes: unknown[] } }).inbox.answers.length, 1);
		const taken = publish(asked, "stall", [ASK], KEEPER, [{ id: "stall/which", what: "Ordered" }, { id: "n1", what: "Louder now" }]);
		assert.deepEqual((look(taken.facts, taken.hand, {}, KEEPER) as { inbox: object }).inbox, { dumps: [], answers: [], notes: [], edits: [] });
		assert.deepEqual(Object.keys(publish(taken, "stall", []).hand).sort(), ["ans:stall/which", "note:n1", "taken:n1"]);
	});
});

describe("taking a change back", () => {
	it("brings back what it changed, unless that changed since", () => {
		const next = step(START, { items: [{ id: "heater", next: "Buy one" }, { id: "cups", area: "stall", title: "Cups", source: "a list" }], drop: ["hall"] });
		const back = undone(next.facts, next.hand, 2, next.keys, START.facts, "Ann", now());
		const whole = back.facts.whole();
		assert.equal((whole["item:heater"] as Item).next, "Compare two heaters");
		assert.equal((whole["item:heater"] as Item).past?.[0]?.[1].next, "Buy one");
		assert.equal(whole["item:cups"], undefined);
		assert.equal((whole["item:hall"] as Item).title, "The hall");
		const later = step(next, { items: [{ id: "heater", next: "Bought" }] });
		assert.match(refusal(() => undone(later.facts, later.hand, 2, next.keys, START.facts, "Ann", now())), /Winter corner has changed since/);
	});
});

describe("taking back what others built on", () => {
	const back = (on: Both, rev: number, keys: readonly string[], earlier: Both) => undone(on.facts, on.hand, rev, keys, earlier.facts, "Ann", now()).facts.whole();
	it("leaves an entry as its Keeper last published it, and brings back a lane whole", () => {
		const asked = publish(START, "stall", [ASK]);
		const moved = step(asked, { items: [{ id: "heater", area: "play" }] });
		const anew = publish(moved, "stall", [{ ...ASK, title: "Which one, then?" }]);
		const entry = back(anew, moved.rev, moved.keys, asked)["entry:stall/which"] as Entry;
		assert.deepEqual([entry.title, entry.area], ["Which one, then?", "Tea stall"]);
		const gone = step(asked, { drop: ["lane:stall"] });
		assert.equal(gone.facts["entry:stall/which"], undefined);
		assert.equal((back(gone, gone.rev, gone.keys, asked)["entry:stall/which"] as Entry).title, "Which heater?");
	});

	it("does not undo later words about the themes", () => {
		const theme = (words: string) => ({ slots: [{ id: "craft", name: "Craft", words, strands: [] }] });
		const two = step(START, theme("Rest more.")), three = step(two, theme("Rest most."));
		assert.equal((back(two, two.rev, two.keys, START).slots as { words: string }[])[0]!.words, "Get better at tea.");
		assert.match(refusal(() => back(three, two.rev, two.keys, START)), /themes have changed since/);
	});
});

describe("the example", () => {
	it("goes without a word of the person's that is about nothing invented", () => {
		const hand = { "sent:real": { text: "MY REAL WORDS" }, "draft:whole": { text: "half" }, "note:a": { plant: null, text: "keep" }, "taken:a": { what: "kept" }, "note:b": { plant: "roof", text: "about the example" }, "taken:b": { what: "x" }, "done:roof": { at: "" }, "draft:edit": { id: "roof", text: {} }, settings: { mask: false } };
		assert.deepEqual(Object.keys(cleared({ meta: { sample: true } }, hand).hand).sort(), ["draft:whole", "note:a", "sent:real", "settings", "taken:a"]);
	});

	it("passes the checks agents pass", () => {
		const sample = sampleAt("2026-12-29");
		let on: Both = step(EMPTY, sample.change);
		for (const { lane, doing, entries } of sample.publish) {
			const out = published(on.facts, on.hand, lane, doing, entries, undefined, CHIEF, now());
			on = { facts: out.facts.whole(), hand: out.hand.whole() };
		}
		assert.ok(Object.keys(on.facts).length > 3);
	});
});

describe("the history", () => {
	const at = (name: string) => join(folder, name);
	const git = (dir: string, ...args: string[]) => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", maxBuffer: 1e8 });
	const story = async (dir: string) => {
		await history.commit(dir, {}, {}, "Begun", "Grounds", { rev: 0, by: "person", keys: [] });
		await history.commit(dir, START.facts, {}, "The first plants", "Chief", { rev: 1, by: "agent", keys: START.keys });
		const two = step(START, { why: "Winter corner moves on", items: [{ id: "heater", next: "Buy one" }] });
		await history.commit(dir, two.facts, { "note:n1": { plant: "heater", title: "Winter corner", text: "Not gas", at: "", sent: "x" }, "draft:whole": { text: "half a word" } }, "Winter corner moves on", "Chief", { rev: 2, by: "agent", keys: two.keys });
		const three = step(two, { items: [{ id: "hall", next: "Call again" }] });
		await history.commit(dir, three.facts, {}, "The hall called", "Chief", { rev: 3, by: "agent", keys: three.keys });
		return { two, three };
	};

	it("is one straight line, a commit per change, readable without Pi Roam", async () => {
		const dir = at("line");
		await story(dir);
		assert.equal(git(dir, "rev-list", "--count", "HEAD").trim(), "4");
		assert.equal(git(dir, "status", "--porcelain"), "");
		assert.match(git(dir, "show", "HEAD:grounds.md"), /## Tea stall[\s\S]*Winter corner[\s\S]*Next: Buy one/);
		assert.ok(!git(dir, "log", "-p").includes("half a word"), "words not sent stay out");
		const found = (await history.before(dir, 2))!;
		assert.equal((found.facts["item:heater"] as Item).next, "Compare two heaters");
		assert.ok(found.keys.includes("item:heater"));
		assert.equal(await history.before(dir, 9), undefined);
		assert.deepEqual((await history.each(dir, "item:heater", (one) => (one["item:heater"] as Item).next)).map(({ value }) => value), ["Compare two heaters", "Buy one"]);
	});

	it("does not take a change back when the one before it is missing, nor bring an example back", async () => {
		const dir = at("gap"), two = step(START, { items: [{ id: "heater", next: "TWO" }] }), three = step(two, { items: [{ id: "heater", state: "stop" }] });
		await history.commit(dir, START.facts, {}, "one", "Chief", { rev: 1, by: "agent", keys: START.keys });
		await history.commit(dir, three.facts, {}, "three", "Chief", { rev: 3, by: "agent", keys: three.keys });
		assert.equal(await history.before(dir, 3), undefined);
		const shown = at("shown"), example = { ...START.facts, meta: { ...meta(START.facts), sample: true } };
		await history.commit(shown, example, {}, "An invented example", "Ann", { rev: 1, by: "person", keys: [] });
		await history.commit(shown, two.facts, {}, "real", "Chief", { rev: 2, by: "agent", keys: two.keys });
		assert.deepEqual((await history.before(shown, 2))!.facts, {});
	});

	it("survives odd words and a stop at any moment, and never writes into a repository above", async () => {
		const above = at("above"), dir = join(above, "grounds");
		mkdirSync(join(dir, ".git"), { recursive: true });
		git(above, "init", "-q", "-b", "main");
		await history.commit(dir, START.facts, {}, "x\x1e\x1f\n\ny\0", "A\x1f<b>", { rev: 1, by: "agent", keys: START.keys });
		assert.throws(() => git(above, "rev-parse", "HEAD"));
		for (const left of ["index.lock", "HEAD.lock", "refs/heads/main.lock"]) writeFileSync(join(dir, ".git", left), "");
		writeFileSync(join(dir, ".git", "index"), "cut");
		const two = step(START, { items: [{ id: "heater", next: "TWO" }] });
		await history.commit(dir, two.facts, {}, "two", "Chief", { rev: 2, by: "agent", keys: two.keys });
		assert.ok((await history.before(dir, 2)) !== undefined);
		await history.erase(dir, ["heater"]);
		assert.equal(git(dir, "rev-list", "--count", "HEAD").trim(), "2");
	});

	it("erases from every version, and keeps the rest in its place", async () => {
		const dir = at("gone");
		const { three } = await story(dir);
		const dates = git(dir, "log", "--format=%ct %ci");
		await history.erase(dir, ["heater"]);
		const all = git(dir, "log", "-p", "--all", "--format=%B");
		for (const word of ["Winter corner", "Compare two heaters", "Buy one", "Not gas"]) assert.ok(!all.includes(word), `${word} is gone`);
		assert.match(all, /The hall/);
		assert.equal(git(dir, "log", "--format=%ct %ci"), dates);
		assert.equal(git(dir, "status", "--porcelain"), "");
		assert.deepEqual((await readdir(folder)).filter((name) => name.startsWith("gone")), ["gone"]);
		// No loose object holds it either.
		const objects = git(dir, "cat-file", "--batch-all-objects", "--batch-check=%(objectname)").trim().split("\n");
		assert.ok(!objects.some((one) => git(dir, "cat-file", "-p", one).includes("Winter corner")));
		const left = without(three.facts, three.hand, ["heater"]);
		assert.deepEqual(without({}, { "draft:edit": { id: "heater", text: { next: "x" } }, "draft:note": { plant: "heater", text: "x" }, "draft:whole": { text: "x" } }, ["heater"]).hand, { "draft:whole": { text: "x" } });
		assert.ok(!JSON.stringify([left.facts, left.hand]).includes("Winter corner"));
		assert.deepEqual(mentions({ ...left.facts, "item:x": { title: "Like the Winter corner" } }, {}, left.names), ["item:x"]);
		// Again: nothing left to do, nothing broken.
		await history.erase(dir, ["heater"]);
		assert.equal(git(dir, "rev-list", "--count", "HEAD").trim(), "4");
	});
});
