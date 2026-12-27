// The garden without Pi: what its code may do, what a change may not do unseen, and that history is one line.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { lanes } from "../core/lanes.ts";
import { type Garden, placed, summary } from "../core/model.ts";
import { commit, create, log, sourceAt } from "../core/repo.ts";
import { run } from "../core/run.ts";
import { type Grown, tended, touched } from "../core/tend.ts";

const DINNER = await readFile(new URL("../examples/dinner.jsx", import.meta.url), "utf8");
const grown = async (source: string): Promise<Grown> => ({ source, garden: await run(source), kept: [] });
const one = (inside: string, before = "") => `${before}\nexport default (\n<Garden title="T">\n${inside}\n</Garden>\n);\n`;
const numbers = (garden: Garden) => placed(garden).map(({ part, number }) => `${number} ${part.id}`);

describe("the code", () => {
	it("reaches no file, network, process or environment", async () => {
		const tries = {
			file: `process.getBuiltinModule("fs").readFileSync("/etc/hosts", "utf8")`,
			write: `process.getBuiltinModule("fs").writeFileSync("/tmp/garden-escape", "x")`,
			process: `process.getBuiltinModule("child_process").execSync("id")`,
			worker: `new (process.getBuiltinModule("worker_threads").Worker)("1", { eval: true })`,
		};
		for (const [name, code] of Object.entries(tries)) {
			const said = await run(one("{tried}", `let tried; try { ${code}; tried = "REACHED"; } catch (error) { tried = error.code; }`));
			assert.equal(said.body[0]?.kind === "text" && said.body[0].text, "ERR_ACCESS_DENIED", name);
		}
		let heard = 0;
		const server = createServer((socket) => socket.destroy()).on("connection", () => heard++);
		await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
		const { port } = server.address() as { port: number };
		await run(one("x", `process.getBuiltinModule("net").connect(${port}, "127.0.0.1").on("error", () => {}); fetch("http://127.0.0.1:${port}").catch(() => {});`));
		server.close();
		assert.equal(heard, 0, "network");
		const garden = await run(one(`{Object.keys(process.env).filter((key) => !key.startsWith("__CF")).join() || "empty"}`));
		assert.equal(garden.body[0]?.kind === "text" && garden.body[0].text, "empty");
	});
	it("is stopped when it runs on", async () => {
		await assert.rejects(run(one("x", "while (true);")), /longer than 2 s/);
	});
	it("computes: loops and parts of its own", async () => {
		const garden = await run(one(`{[1, 2].map((n) => <Step n={n} />)}`, `const Step = ({ n }) => <Node id={"s" + n} title={"Step " + n}>Takes {n} min</Node>;`));
		assert.deepEqual(numbers(garden), ["1 s1", "2 s2"]);
		assert.equal(garden.body[0]?.kind === "node" && garden.body[0].body[0]?.kind === "text" && garden.body[0].body[0].at, null);
	});
	it("says what is wrong and where", async () => {
		await assert.rejects(run(one(`<Node title="x" />\n<Node id="a" title="A" needs="b" color="red" />\n<div>x</div>`)), (error: Error) => {
			for (const part of [/line 4: <Node> needs an id/, /"a" needs "b", which is not there/, /looks are not a garden's/, /write text as Markdown/]) assert.match(error.message, part);
			return true;
		});
		await assert.rejects(run(one(`<Node id="a" title="A" needs="b" /><Node id="b" title="B" needs="a" />`)), /wait for each other: a → b → a/);
		await assert.rejects(run(one(`<Figure title="f"><svg viewBox="0 0 1 1"><rect tone="url(x)" onClick="x" /><script /></svg></Figure>`)), /takes no onClick[\s\S]*no part of a figure|no part of a figure/);
	});
	it("keeps Markdown's lines", async () => {
		const garden = await run(one(`<Node id="a" title="A">\n\t\tOne:\n\n\t\t- x\n\t\t  - y\n\t\t- &lt;5 min\n\t</Node>`));
		assert.equal(garden.body[0]?.kind === "node" && garden.body[0].body[0]?.kind === "text" && garden.body[0].body[0].text, "One:\n\n- x\n  - y\n- <5 min");
	});
});

describe("the gardener's change", () => {
	it("grows step 2 and leaves the others where they are", async () => {
		const before = await grown(DINNER);
		const next = await tended(before, {
			edits: [{ old: "			Brown it, then braise until soft.\n", new: `			Brown it, then braise until soft.\n			<Choice id="pot" title="Which pot?">\n				<Node id="pressure" title="Pressure cooker, 35 min" />\n				<Node id="iron" title="Cast iron, 2 h" />\n			</Choice>\n` }],
		});
		assert.deepEqual(numbers(next.garden), ["1 prep", "2 belly", "2.1 pot", "2.1.1 pressure", "2.1.2 iron", "3 fish", "4 greens", "5 serve"]);
		assert.deepEqual(next.changed.map(({ id, touch }) => `${touch} ${id}`), ["new pot", "new pressure", "new iron"]);
	});
	it("drops or moves nothing unseen", async () => {
		const before = await grown(DINNER);
		const greens = /\t\t<Node id="greens"[\s\S]*?<\/Node>\n/.exec(DINNER)![0];
		await assert.rejects(tended(before, { source: DINNER.replace(greens, "").replace("belly, fish, greens", "belly, fish") }), /drops greens/);
		const moved = DINNER.replace(greens, "").replace(`\t\t<Node id="fish"`, `${greens}\t\t<Node id="fish"`);
		await assert.rejects(tended(before, { source: moved }), /moves/);
		assert.equal((await tended(before, { source: moved, moves: true })).changed.length, 0);
	});
	it("leaves alone what the person is editing and what they wrote", async () => {
		const mine = await touched(await grown(DINNER), { id: "fish", n: 0, was: "8 minutes on high heat, once the stove is free.", text: "7 minutes, it is a <small> one.\nNo {salt}." });
		const fish = placed(mine.garden).find(({ part }) => part.id === "fish")!.part.body[0]!;
		assert.equal(fish.kind === "text" && fish.text, "7 minutes, it is a <small> one.\nNo {salt}.");
		const old = "7 minutes, it is a &lt;small&gt; one.";
		await assert.rejects(tended(mine, { edits: [{ old, new: "9 minutes." }] }), /holds the person's own text/);
		assert.deepEqual((await tended(mine, { edits: [{ old, new: "9 minutes." }], overrides: [{ part: "fish", why: "It weighs 900 g" }] })).overrode, ["fish"]);
		await assert.rejects(tended(mine, { edits: [{ old: `title="Serve"`, new: `title="Eat"` }] }, "serve"), /is editing "serve"/);
	});
});

describe("the person's change", () => {
	it("ticks, picks and answers in place, and says no where code worked it out", async () => {
		const start = await grown(one(`<Choice id="c" title="C"><Node id="a" title="A" /><Node id="b" title="B" /></Choice>\n<Ask id="q" title="Q?" options={["x", "y"]} />\n{[1].map(() => <Node id="k" title="K" />)}{[1, 2].map((n) => <Node id={"n" + n} title="N" />)}`));
		const picked = await touched(start, { id: "c", pick: "b" });
		assert.match(picked.source, /<Choice pick="b" id="c"/);
		assert.match((await touched(picked, { id: "c", pick: null })).source, /<Choice id="c"/);
		assert.equal(summary(start.garden).asks.length, 1);
		assert.equal(summary((await touched(start, { id: "q", answer: 'the "y" one' })).garden).asks.length, 0);
		await assert.rejects(touched(start, { id: "n1", state: "done" }), /leave a note/);
	});
});

describe("history", () => {
	it("is one line, with whose turn and a version to read again", async () => {
		const dir = await mkdtemp(join(tmpdir(), "garden-"));
		try {
			await create(dir);
			const first = await grown(DINNER);
			await commit(dir, first.source, first.garden, "Plan the dinner", "Gardener", { by: "gardener", turn: { session: "s", conversation: "1", entry: 7 }, changed: [], kept: [] });
			const second = await touched(first, { id: "prep", state: "done" });
			const made = await commit(dir, second.source, second.garden, "Tick prep", "Ann <x>\n", { by: "person", changed: second.changed, kept: second.kept });
			const all = await log(dir, 10);
			assert.deepEqual(all.map(({ message, by }) => `${by}: ${message}`), ["person: Tick prep", "gardener: Plan the dinner"]);
			assert.deepEqual(all[1]!.turn, { session: "s", conversation: "1", entry: 7 });
			assert.equal(all[0]!.sha, made.sha);
			assert.equal(await sourceAt(dir, all[1]!.sha), DINNER);
			assert.match(await readFile(join(dir, "garden.md"), "utf8"), /## 1 Prep everything \(✓ done\)/);
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});
});

describe("the graph", () => {
	it("runs a chain straight down and gives what waits elsewhere a lane", async () => {
		const { lane, width, links } = lanes(placed(await run(DINNER)));
		assert.deepEqual(["prep", "belly", "fish", "serve"].map((id) => lane.get(id)), [0, 0, 1, 0]);
		assert.equal(lane.get("greens"), 2);
		assert.equal(width, 3);
		assert.equal(links.length, 5);
	});
});

it("a part says its evidence, its last check and whom it waits for", async () => {
	const of = (attrs: string) => run(`export default <Garden title="G"><Node id="a" title="A" ${attrs} /></Garden>`);
	const [a] = (await of('from="log, day 2; README.md" checked="2026-12-20" waits="Ann, 2027-01-02"')).body;
	assert.deepEqual(a!.kind === "node" && [a.from, a.checked, a.waits], [["log, day 2", "README.md"], "2026-12-20", ["Ann", "2027-01-02"]]);
	await assert.rejects(of('checked="yesterday"'), /checked is a day/);
});

it("says when a figure's words are cut off", async () => {
	const of = (y: number) => run(`export default <Garden title="G"><Figure title="F"><svg viewBox="0 0 100 50"><text x="5" y={${y}}>low</text></svg></Figure></Garden>`);
	await of(45);
	await assert.rejects(of(60), /"low" stands outside/);
});

it("counts a part under another parent as moved", async () => {
	const { tended } = await import("../core/tend.ts");
	const at = (body: string) => `export default <Garden title="G">${body}</Garden>`;
	const before = await tended(null, { source: at('<Node id="a" title="A" /><Node id="b" title="B" />') });
	const source = at('<Node id="a" title="A"><Node id="b" title="B" /></Node>');
	await assert.rejects(tended(before, { source }), /this moves b/);
	await tended(before, { source, moves: true });
});

it("lets a part that came from data go with the data", async () => {
	const { tended } = await import("../core/tend.ts");
	const source = 'export default <Garden title="G"><Node id="a" title="A" />{data.map((id) => <Node id={id} title={id} />)}</Garden>';
	const before = await tended(null, { source, data: ["x", "y"] });
	assert.deepEqual((await tended(before, { source, data: ["y"] })).changed, [{ id: "x", touch: "removed", what: [] }]);
});

it("shows the example as its code stands", async () => {
	const { exampleNow } = await import("../examples/draw.ts");
	assert.deepEqual(JSON.parse(await readFile(new URL("../view/example.json", import.meta.url), "utf8")), await exampleNow());
});

it("tells who watches the gardens of each change, and of none after they stop", async () => {
	const { dropCard, watchCards, writeCard } = await import("../cards.ts");
	const root = await mkdtemp(join(tmpdir(), "hc-cards-"));
	try {
		const card = (garden: string) => ({ garden, session: "s", title: garden, now: null, asks: [], parts: 1, done: 0, at: 1, last: "" });
		await writeCard(root, card("a"));
		const heard: string[] = [];
		const { now, stop } = await watchCards(root, (cards) => heard.push(cards.map((one) => one.garden).toSorted().join()));
		assert.deepEqual(now.map((one) => one.garden), ["a"]);
		const settled = () => new Promise((done) => setTimeout(done, 50));
		await writeCard(root, card("b"));
		await settled();
		await dropCard(root, "a");
		await settled();
		assert.deepEqual(heard, ["a,b", "b"]);
		stop();
		await dropCard(root, "b");
		await settled();
		assert.equal(heard.length, 2);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});
