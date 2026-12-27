// The ledger on a real worker, through code mode and Pi Roam's own subagents: who sees what, and who is told.
import assert from "node:assert/strict";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/pi-roam/v1";
import { ROOT_CONVERSATION_ID } from "@earendil-works/pi-roam/v1/worker";
import { inputs, named, notices, quiet, session, spawn, write } from "./session.ts";

test("separate swarms neither see, change nor message each other; members of one do message", async () => {
	await session((agent, last) => {
		if (agent === "main")
			return last.endsWith("go")
				? { run: `${write({ swarm: "audit", rows: [{ key: "secret", goal: "Check the parser" }] })};${spawn("docs", "audit/web")}${spawn("audit/api")}` }
				: "noted";
		if (last.includes("agent:") && agent !== "audit/web") {
			const other = agent === "docs" ? "audit/api" : "docs";
			return { run: `const out = {};
				const run = async (name, call) => { try { out[name] = await call(); } catch (error) { out[name] = { thrown: String(error) }; } };
				await run("read", () => tools.hc__ampi__swarm__read({}));
				await run("other", () => tools.hc__ampi__swarm__read({ swarm: "${other}" }));
				await run("write", () => tools.hc__ampi__swarm__write({ swarm: "${other}", rows: [{ key: "x", goal: "x" }] }));
				await run("status", () => tools.hc__ampi__swarm__status({ minutes: 1 }));
				await run("send", () => tools.pi__subagents__tools__send({ to: "${other}", message: "psst" }));
				await run("wait", () => tools.pi__subagents__tools__send({ to: "${other}", message: "psst", wait: true }));
				await run("answer", () => tools.pi__subagents__tools__answer({ name: "${other}" }));
				await run("peer", () => tools.pi__subagents__tools__send({ to: "audit/web", message: "the parser moved" }));
				await tools.pi__subagents__tools__send({ to: "main", message: "${agent} saw " + JSON.stringify(out) });` };
		}
		return "finished";
	}, async (h) => {
		await h.ask("go", ctx);
		await quiet(h);
		for (const agent of ["docs", "audit/api"]) {
			const { text } = (await inputs(h, ROOT_CONVERSATION_ID)).find((input) => input.text.includes(`${agent} saw `))!;
			const out = JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1));
			assert.deepEqual(out.read.swarms.map(({ rows }: { rows: { key: string }[] }) => rows.map(({ key }) => key)), [agent === "docs" ? [] : ["secret"]]);
			assert.equal(out.other.code, "swarm");
			assert.equal(out.write.code, "swarm");
			assert.ok(out.status.thrown, "the interval is main's");
			for (const blocked of ["send", "wait", "answer"]) assert.match(out[blocked].thrown, /not in your swarm/);
			if (agent === "docs") assert.match(out.peer.thrown, /not in your swarm/);
			else assert.deepEqual(out.peer, { sent: true });
			assert.ok(!(await inputs(h, await named(h, agent))).some(({ text }) => text.includes("psst")));
		}
		assert.equal((await inputs(h, await named(h, "audit/web"))).filter(({ text }) => text.includes("the parser moved")).length, 1);
	});
});

test("two agents that claim one row from the same version: exactly one gets it", async () => {
	const claims: string[] = [];
	const both = Promise.withResolvers<void>();
	let arrived = 0;
	await session(async (agent, last) => {
		if (agent === "main")
			return last.endsWith("go")
				? { run: `${write({ swarm: "audit/", rows: [{ key: "a", goal: "Check a" }] })};${spawn("audit/api", "audit/web")}` }
				: "noted";
		if (last.includes("agent:")) {
			if (++arrived === 2) both.resolve();
			await both.promise;
			return { run: `return ${write({ rows: [{ key: "a", version: 1, state: "doing" }] })}` };
		}
		if (last.includes('"version":2') && !last.includes("refused")) {
			claims.push("won");
			return { run: `return "closed " + JSON.stringify(${write({ rows: [{ key: "a", version: 2, state: "done", note: "Fine" }] })})` };
		}
		if (last.includes("refused")) claims.push("lost");
		return "finished";
	}, async (h) => {
		await h.ask("go", ctx);
		await quiet(h);
		assert.deepEqual(claims.sort(), ["lost", "won"]);
		const told = await notices(h);
		assert.equal(told.length, 1, told.join("\n---\n"));
		assert.match(told[0], /No agent of audit\/ is working any more\.\naudit\/ 1 done\./);
	});
});

test("a question reaches its owner, the answer wakes who asked, and main hears once", async () => {
	await session((agent, last) => {
		if (agent === "main") return last.endsWith("go") ? { run: spawn("audit/web") + spawn("audit/api") } : "noted";
		if (last.includes("agent:")) return agent === "audit/api"
			? { run: `return ${write({ rows: [{ key: "report", goal: "Write it", state: "doing" }, { key: "port", goal: "Which port?", owner: "audit/web" }] })}` }
			: "ready";
		if (last.includes("changed for you") && agent === "audit/web")
			return { run: `return ${write({ rows: [{ key: "port", version: 1, state: "done", note: "8080" }] })}` };
		if (last.includes("changed for you") && last.includes("8080"))
			return { run: `return ${write({ rows: [{ key: "report", version: 1, state: "done", note: "Uses 8080" }] })}` };
		return "finished";
	}, async (h) => {
		await h.ask("go", ctx);
		await quiet(h);
		const toWeb = (await inputs(h, await named(h, "audit/web"))).slice(1);
		assert.equal(toWeb.length, 1);
		assert.deepEqual(toWeb.map(({ author }) => author.kind === "conversation" && author.name), ["audit/api"]);
		assert.equal((await inputs(h, await named(h, "audit/api"))).slice(1).length, 1);
		const told = await notices(h);
		assert.equal(told.length, 1, told.join("\n---\n"));
		assert.match(told[0], /audit\/ 2 done/);
	});
});

test("a graph runs itself: each row starts when its needs are done, and main is told of the end only", async () => {
	const order: string[] = [];
	await session((agent, last) => {
		if (agent === "main") return last.endsWith("go") ? { run: `${spawn("b/one", "b/two")}return ${write({ swarm: "b/", rows: [
			{ key: "left", goal: "L", owner: "b/one" }, { key: "right", goal: "R", owner: "b/two" },
			{ key: "join", goal: "J", owner: "b/two", needs: ["left", "right"] }, { key: "last", goal: "Z", owner: "b/one", needs: ["join"] },
		] })}` } : "noted";
		const row = /\{"key":"(\w+)","version":(\d+).*"state":"open"/.exec(last);
		if (!last.includes("changed for you") || row === null) return "finished";
		order.push(row[1]);
		return { run: `return ${write({ rows: [{ key: row[1], version: Number(row[2]), state: "done" }] })}` };
	}, async (h) => {
		await h.ask("go", ctx);
		await quiet(h);
		assert.deepEqual([order.slice(0, 2).sort(), order.slice(2)], [["left", "right"], ["join", "last"]]);
		const told = await notices(h);
		assert.match(told.at(-1)!, /b\/ 4 done/);
	});
});

test("an agent that stops with its row unfinished is reported once, and a blocked row at once", async () => {
	await session((agent, last) => {
		if (agent === "main") {
			if (last.endsWith("go")) return { run: `${spawn("audit/web", "audit/api")}return ${write({ swarm: "audit/", rows: [{ key: "a", goal: "Check a", owner: "audit/web" }, { key: "b", goal: "Check b", owner: "audit/api" }] })}` };
			return "noted";
		}
		if (last.includes("changed for you") && agent === "audit/api")
			return { run: `return ${write({ rows: [{ key: "b", version: 1, state: "blocked", note: "No access" }] })}` };
		return "I looked at it and stopped.";
	}, async (h) => {
		await h.ask("go", ctx);
		await quiet(h);
		const alarms = (await inputs(h, ROOT_CONVERSATION_ID)).filter(({ text }) => text.includes("changed for you"));
		assert.equal(alarms.length, 1);
		assert.match(alarms[0].text, /"key":"b".*No access/);
		const told = await notices(h);
		assert.equal(told.length, 1, told.join("\n---\n"));
		assert.match(told[0], /audit\/ 1 open, 1 blocked\. Agents: audit\/web, audit\/api idle\./);
	});
});

test("a tools allowlist that names the ledger keeps it; an agent without it owns no row", async () => {
	await session((agent, last) => {
		if (agent === "main") {
			if (last.endsWith("go")) return { run: `
				await tools.pi__subagents__tools__spawn({ name: "audit/web", task: "agent:audit/web", tools: ["hc__ampi__swarm"] });
				await tools.pi__subagents__tools__spawn({ name: "audit/api", task: "agent:audit/api", tools: [] });
				const give = (key, owner) => tools.hc__ampi__swarm__write({ swarm: "audit/", rows: [{ key, goal: "Check", owner }] });
				return { assigned: [await give("a", "audit/web"), await give("b", "audit/api")] };` };
			return "noted";
		}
		if (last.includes("changed for you")) return { run: `return ${write({ rows: [{ key: "a", version: 1, state: "done", note: "Fine" }] })}` };
		return "finished";
	}, async (h) => {
		await h.ask("go", ctx);
		await quiet(h);
		const assigned = h.results().map(({ text }) => text).join("\n");
		assert.match(assigned, /"told":\s*\["audit\/web"\]/);
		assert.match(assigned, /audit\/api has no task ledger tools/);
		assert.match((await notices(h)).at(-1)!, /audit\/ 1 done/);
	});
});

test("a write to a row without its version stops the script; a stale one is an answer", async () => {
	const shown: string[] = [];
	const wrote = (row: object) => write({ swarm: "audit/", rows: [{ key: "a", ...row }] });
	await session((_agent, last) => {
		if (last.endsWith("go")) return { run: `${wrote({ goal: "Check a" })}; ${wrote({ state: "done" })}; return "went on";` };
		shown.push(last);
		if (shown.length === 1) return { run: `const caught = ${wrote({ state: "done" })}.catch((error) => "caught " + error.message); const stale = ${wrote({ version: 7, state: "done" })}; return [caught, stale.code, stale.row.state];` };
		return "finished";
	}, async (h) => {
		await h.ask("go", ctx);
		await quiet(h);
		assert.match(shown[0]!, /Nothing was written: a is at version 1; it already exists.*"state":"open"/s);
		assert.doesNotMatch(shown[0]!, /went on/);
		assert.match(shown[1]!, /caught Nothing was written.*"version",\s*"open"/s);
	});
});
