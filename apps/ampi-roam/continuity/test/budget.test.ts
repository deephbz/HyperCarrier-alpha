// A budget is the owner's choice for a session that may run for weeks. On a real server and worker, with a
// scripted model. Detects: a budget that a restart, a new model or an update of AmPi loses or changes.
import assert from "node:assert/strict";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { type TestContext, test } from "node:test";
import { BACKGROUND_CONTEXT as ctx, sessionOf, until, withAbortSignal, withTicks } from "@earendil-works/pi-roam/v1";
import { callerKey, makeWorkspace, SessionAccess, Things } from "@earendil-works/pi-roam/v1/server";
import { AgentKind, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { ids, owner, ROOT_CONVERSATION as conversation, TEST_MODEL_PROVIDER, testModelProvider, testServer, thingsStore } from "@earendil-works/pi-roam/v1/testing";
import { Diagnostics, type Report } from "../../diagnostics/contract.ts";
import { BudgetControl, BudgetStatus, type Change, type Status } from "../contract.ts";

/** A session of a Pi whose server and workers are real processes. */
async function world(t: TestContext) {
	let server = await testServer({ plugins: [import.meta.dirname + "/../..", TEST_MODEL_PROVIDER], idleMs: 60_000 }, ctx);
	t.after(() => server.close(ctx));
	const by = await owner(server, ctx);
	const { pi: workspace } = await thingsStore(server.host, ctx);
	const provider = await testModelProvider(server, { workspace, by }, ctx);
	// The first call after a restart waits until the session's process is up: 15 s was too short on a busy machine.
	const as = <T>(work: (root: any) => Promise<T>) => server.host.root(work, withAbortSignal(AbortSignal.timeout(45_000), ctx), { principal: by });
	const session = await as(async (root) => sessionOf((await makeWorkspace(await root.get(Things, {}), SessionWorkspace, {
		workspace, name: "Long work", by: { kind: "person", person: by.person }, input: { model: { provider, model: ids.model("faux-1"), thinking: "off" } },
	}, root)).workspace));
	const agent = <T>(work: (agent: any, root: any) => Promise<T>) => as(async (root) => {
		const answer = await until((await root.get(SessionAccess, { session, callerKey: callerKey(by) })).answer as any, (value) => value !== undefined, root) as any;
		return work(withTicks(await root.get(AgentKind.contract, { workspace: session, thing: answer.agentThing }), "configure"), root);
	});
	return {
		agent,
		status: (done: (status: Status) => boolean) => as(async (root) => until((withTicks(await root.get(BudgetStatus, { session, conversation }), "read") as any).snapshot, done, root) as Promise<Status>),
		report: () => as(async (root) => (withTicks(await root.get(Diagnostics, { session }), "read") as any).report({}, root) as Promise<Report>),
		settings: () => agent(async (it, root) => (await until(it.settings, () => true, root) as any).rows.find((row: any) => row.conversation === conversation)?.compaction),
		apply: async (change: Omit<Change, "session" | "conversation">) =>
			(await (await server.client(by, ctx)).get(BudgetControl, {}, ctx)).apply({ session, conversation, ...change }, ctx),
		/** Restarts Pi; `between` gets the session's stored data while nothing runs. */
		restart: async (between?: (store: DatabaseSync) => void) => {
			await server.stop(ctx);
			if (between) {
				const store = new DatabaseSync(join(server.dataDir, "workers", session, "store.sqlite"));
				between(store);
				store.close();
			}
			server = await server.restart(ctx);
		},
	};
}
const at = (working: number, percent: number) => ({ budget, applied }: Status) => applied && budget?.working === working && budget.percent === percent;

test("a session keeps its budget over restarts and on every model it changes to", { timeout: 110_000 }, async (t) => {
	const { status, settings, agent, apply, restart, report } = await world(t);
	const { target, revision } = await status(({ ready }) => ready);
	const { provider, model, capacity, reserve } = target!;
	const change = (name: string) => agent((it, root) => it.setModel({ conversation, model: { provider, model: ids.model(name), thinking: "off" } }, root));
	const saved = await apply({ revision, next: { provider, model, capacity, reserve, working: 60_000, percent: 90 } });
	assert.ok(saved.ok, saved.message);
	await status(at(60_000, 90));
	await restart();
	await status(at(60_000, 90));

	const other = model === "faux-1" ? "faux-thinking" : "faux-1";
	await change(other);
	for (let applied: boolean | undefined; !applied; ) {
		const { problems, now } = (await report()).compaction!;
		assert.deepEqual(problems, [], "a budget on its way to the new model is no problem");
		applied = now.model === other && now.budget?.applied;
	}
	const moved = await status((now) => at(60_000, 90)(now) && now.budget!.model === other);
	assert.equal(moved.budget!.trigger, 54_000);
	assert.deepEqual(Object.keys((await settings()).modelOverrides), [`${provider}/${other}`], "the old model keeps nothing of it");
	await restart();
	await status((now) => at(60_000, 90)(now) && now.budget!.model === other);

	await change(model);
	const back = await status((now) => at(60_000, 90)(now) && now.budget!.model === model);
	assert.ok((await apply({ revision: back.revision })).ok);
	assert.equal(await settings(), null, "removing it leaves nothing behind");
});

// What an earlier AmPi stored: the definition as Chord wrote it, and a choice as it was saved.
const DEFINITION = '{"table":"hc.ampi.continuity-worker:hc.ampi.continuity","version":5,"state":"ready","columns":{"conversation":{"type":"str"},"record":{"type":"json","version":5,"fingerprint":"5a756a6f981aee1e"}},"key":["conversation"],"fingerprint":"4137418d26f7d410","indexes":{}}';

test("an update keeps the budget that an earlier version saved", { timeout: 110_000 }, async (t) => {
	const { status, settings, agent, apply, restart } = await world(t);
	const { provider, model, capacity, reserve } = (await status(({ ready }) => ready)).target!;
	const thresholds = { reserveTokens: reserve, backgroundTokens: capacity - reserve - 54_000 + 1 };
	await agent((it, root) => it.setCompaction({ conversation, compaction: { modelOverrides: { [`${provider}/${model}`]: thresholds } } }, root));
	const record = { state: {
		revision: 1, phase: "active", baseline: JSON.stringify({ absent: true, clear: true, map: false, entry: false, pinned: true }),
		budget: { provider, model, capacity, reserve, working: 60_000, percent: 90, keepset: false, revision: 1, trigger: 54_000, backgroundTokens: thresholds.backgroundTokens },
	} };
	const name = "hc.ampi.continuity-worker:hc.ampi.continuity";
	await restart((store) => {
		store.prepare("UPDATE chord_tables SET definition = ? WHERE name = ?").run(DEFINITION, name);
		store.prepare(`INSERT INTO "${name}" VALUES (?, ?, 5, 5)`).run(conversation, JSON.stringify(record));
	});
	const now = await status(at(60_000, 90));
	assert.equal(now.revision, 1);
	const removed = await apply({ revision: 1 });
	assert.ok(removed.ok, removed.message);
	assert.equal(await settings(), null, "removing it leaves nothing behind");
});
