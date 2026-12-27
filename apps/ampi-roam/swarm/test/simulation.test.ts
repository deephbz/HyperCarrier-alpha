// The desired properties in ../README.md under any timing and at every point where the process can die.
// Agents write at random, answer after a second or after an hour, fail, are stopped and archived, and the process
// crashes; then what must hold is checked against what each model was really shown. Detects: a change its owner is not
// shown, a message lost or repeated, main left waiting with work open, talk after the work is finished, and a swarm
// that sees another's rows.
import assert from "node:assert/strict";
import { test } from "node:test";
import { finished, waitsFor } from "../ledger.ts";
import { type Choice, seeded } from "./seeds.ts";
import { Machine, type Reply, World } from "./world.ts";

const MINUTE = 60_000, HOUR = 60 * MINUTE;
const AGENTS = ["a/one", "a/two", "b/one"];
const statuses = async (world: World) => (await world.heard("main")).filter(({ text }) => text.includes("Team status")).length;

/** Lets time pass in which nobody says anything to main, and checks what that time alone may do to it. */
async function pass(world: World, ms: number) {
	const before = await world.state();
	await world.pass(ms);
	const after = await world.state();
	if (before.stopped) assert.ok(after.stopped, "only a person starts a stopped main again");
	if (before.run !== undefined && before.run === after.run) assert.ok(after.unread <= Math.max(1, before.unread), "a busy main has no second unread status");
}

/** What must hold once every model only listens. `lossless`: no archive took a message's reader away. */
async function check(world: World, lossless: boolean) {
	await pass(world, 2 * HOUR);
	const { machine } = world;
	const { swarms, every, paused, stopped, waking, wakes, kept } = await world.state();
	assert.equal(waking, 0, "every delivery is over");
	const heard = await Promise.all([...machine.agents.values()].map((agent) => world.heard(agent)));
	const deliveries = heard.flat().filter(({ status }) => !status).length + kept;
	if (lossless) assert.equal(deliveries, wakes, "each delivery arrives exactly once");
	else assert.ok(deliveries <= wakes, "no delivery arrives twice");

	const open = Object.values(swarms).flatMap((rows) => Object.values(rows)).some(({ state }) => !finished(state));
	const before = await statuses(world), stored = machine.log.length;
	await pass(world, 3 * every + MINUTE);
	const more = (await statuses(world)) - before;
	if (open && !paused && !stopped) assert.ok(more === 3 || more === 4, `main hears at the interval while work is open: ${more}`);
	else assert.equal(more, 0, "no status when paused, stopped or finished");
	if (!open) {
		assert.equal((await world.state()).clocks, 0, "no clock outlives the work");
		assert.equal(machine.log.length, stored, "finished work costs nothing");
	}

	const news = (await world.heard("main")).filter(({ status }) => status).flatMap(({ text }) => text.match(/^\{"key":.*$/gm) ?? []);
	if (!paused && !stopped) assert.ok(Object.values(swarms).every((rows) => Object.values(rows).every(({ untold }) => !untold)), "main was told of every change");
	assert.equal(new Set(news).size, news.length, "a status gives each change once");
	// A status can have come just now.
	while ((await world.state()).run !== undefined) await world.pass(2_000);
	for (const agent of machine.agents.values()) {
		const { text, answered } = await world.shown(agent);
		assert.ok(answered || (agent === "main" ? stopped : machine.archived.has(world.id(agent))), `${agent} answered all it was told`);
		for (const [swarm, rows] of Object.entries(swarms)) {
			if (agent !== "main" && !agent.startsWith(swarm)) {
				assert.ok(!text.includes(`"key":"${swarm[0]}`), `${agent} sees nothing of ${swarm}`);
				continue;
			}
			for (const [key, row] of Object.entries(rows)) {
				if (row.updatedBy.name === agent) continue;
				const knows = text.includes(`"key":"${key}","version":${row.version}`);
				if (row.owner?.name === agent && !(row.state === "open" && waitsFor(rows, row).length > 0) && !machine.archived.has(world.id(agent)))
					assert.ok(knows, `${agent} is shown its row ${key} as it is: ${JSON.stringify({ row, saw: text.match(new RegExp(`"key":"${key}","version":\\d+[^}]*`, "g"))?.at(-1) })}`);
				if (agent === "main" && finished(row.state) && !((paused || stopped) && open))
					assert.ok(knows, `main is shown the end of ${key}`);
			}
		}
	}
	assert.deepEqual(world.errors, []);
}

/** Each write says something of its own, so that a status which repeats one can be told from two alike. */
let writes = 0;
function anyWrite(choice: Choice, agent: string, swarms: Awaited<ReturnType<World["state"]>>["swarms"]): Reply {
	const swarm = agent === "main" ? choice.of(["a/", "b/"]) : agent.slice(0, 2);
	const rows = swarms[swarm] ?? {};
	const key = `${swarm[0]}${choice.to(4)}`;
	const row = rows[key];
	const owner = choice.of([undefined, undefined, null, "main", ...AGENTS.filter((name) => name.startsWith(swarm))]);
	const needs = choice.once(3) ? Object.keys(rows).filter((other) => other !== key && choice.once(2)) : undefined;
	const change = {
		key, note: `write ${++writes}`, ...(row ? { version: choice.once(8) ? row.version + 1 : row.version } : { goal: `Do ${key}` }), ...(owner === undefined ? {} : { owner }),
		...(needs ? { needs } : {}), ...(row ? { state: choice.of(["open", "doing", "blocked", "done", "done", "done", "failed"]) } : {}),
	};
	return { tool: "write", input: { swarm, rows: [row && choice.once(12) ? { key, version: row.version, remove: true } : change] } };
}

test("whatever happens in whatever order, nothing is lost, repeated or left waiting", async () => {
	const seen = { open: 0, finished: 0, paused: 0, stopped: 0, crashes: 0, deliveries: 0 };
	await seeded(60, async (choice) => {
		let listening = false, archived: number | undefined, failing = false;
		const machine = new Machine(async (agent, last, world) => {
			if (listening) return "ok";
			if (agent === "main" && last.includes("SLEEP")) return { tool: "status", input: { minutes: 0 } };
			if (agent === "main" && last.includes("PACE")) return { tool: "status", input: { minutes: 1 + choice.to(60) } };
			if (failing && agent === "main") { failing = false; return { fail: true }; }
			return choice.once(2) ? "ok" : anyWrite(choice, agent, (await world.state()).swarms);
		}, () => (listening ? 1_000 : choice.once(12) ? HOUR : choice.to(5_000)));
		let world = await World.open(machine, AGENTS);
		const acts: { [act: string]: () => Promise<unknown> } = {
			work: () => world.say(choice.of(["main", "main", ...AGENTS.filter((name) => !machine.archived.has(world.id(name)))]), "WORK"),
			more: () => world.say("main", "WORK"),
			pace: () => world.say("main", "PACE"),
			sleep: () => world.say("main", "SLEEP"),
			fail: () => { failing = true; return world.say("main", "WORK"); },
			stop: () => world.stop("main"),
			archive: async () => {
				if (!choice.once(3) || archived !== undefined) return;
				machine.archived.add(world.id("a/two"));
				await world.stop("a/two");
				archived = (await world.heard("a/two")).length;
			},
			crash: async () => { seen.crashes++; world = await world.crash(); },
		};
		for (let step = 0; step < 14; step++) {
			await acts[choice.of(Object.keys(acts))]!();
			await world.pass(choice.of([0, 300, 2_000, 10_000]));
			await pass(world, choice.of([0, 0, 20 * MINUTE]));
		}
		listening = true;
		await check(world, archived === undefined);
		if (archived !== undefined) assert.equal((await world.heard("a/two")).length, archived, "an archived agent is left alone");
		const { swarms, paused, stopped, wakes } = await world.state();
		const open = Object.values(swarms).some((rows) => Object.values(rows).some(({ state }) => !finished(state)));
		seen[stopped ? "stopped" : paused ? "paused" : open ? "open" : "finished"]++;
		seen.deliveries += wakes;
		await world.close();
	});
	if (process.env.SWARM_SEED === undefined) assert.ok(Object.values(seen).every((count) => count > 0), `the runs reach what they check: ${JSON.stringify(seen)}`);
});

test("a process that dies after any stored step goes on from there", async () => {
	// A question, a graph and a blocked row; every agent does its part when told.
	const machine = new Machine((agent, last) => {
		const row = /\{"key":"(\w+)","version":(\d+)[^\n]*"yours":true,"state":"open"/.exec(last);
		if (agent === "main") return last.endsWith("GO") ? { tool: "write", input: { swarm: "a/", rows: [
			{ key: "a1", goal: "First", owner: "a/one" }, { key: "a2", goal: "Second", owner: "a/two", needs: ["a1"] }, { key: "a3", goal: "Stuck", owner: "a/two" },
		] } } : "ok";
		return row ? { tool: "write", input: { rows: [{ key: row[1], version: Number(row[2]), state: row[1] === "a3" ? "blocked" : "done" }] } } : "ok";
	});
	const first = await World.open(machine, AGENTS);
	const setup = machine.log.length;
	await first.say("main", "GO");
	await first.pass(11 * MINUTE);
	assert.deepEqual(Object.values((await first.state()).swarms["a/"]!).map(({ state }) => state), ["done", "done", "blocked"]);
	const steps = machine.log.length;
	await first.close();
	assert.ok(steps - setup > 30, `${steps - setup} stored steps`);
	for (let commits = setup; commits <= steps; commits++) {
		const world = await World.open(machine.at(commits));
		try {
			await check(world, true);
			for (const agent of AGENTS) {
				const texts = (await world.heard(agent)).map(({ text }) => text);
				assert.equal(new Set(texts).size, texts.length, `${agent} is told each thing once`);
			}
		} catch (error) { throw new Error(`after stored step ${commits - setup} of ${steps - setup}`, { cause: error }); }
		await world.close();
	}
});
