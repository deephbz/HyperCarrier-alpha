// Real owner access, session choices and Configure on an isolated Pi Roam server. No model requests.
// The worker's eligibility check is separate: supply its result here for a scripted test provider.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
	BACKGROUND_CONTEXT,
	isChordError,
	sessionOf,
	until,
	withAbortSignal,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { callerKey, makeWorkspace, SessionAccess, Things } from "@earendil-works/pi-roam/v1/server";
import { AgentKind, type CompactionSettings, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	ids,
	owner,
	person,
	ROOT_CONVERSATION,
	TEST_MODEL_PROVIDER,
	testModelProvider,
	testServer,
	thingsStore,
} from "@earendil-works/pi-roam/v1/testing";
import { apply, type Applied, type ApplyPort } from "../apply.ts";
import { transition } from "../ledger.ts";
import type { Budget } from "../types.ts";

test("native Configure preserves inherited settings and external edits, fences stale changes and restores only our field", async (t) => {
	const ctx = withAbortSignal(t.signal, BACKGROUND_CONTEXT);
	const server = await testServer({ plugins: [TEST_MODEL_PROVIDER] }, ctx);
	t.after(() => server.close(BACKGROUND_CONTEXT));
	const by = await owner(server, ctx);
	const guest = await person(server, { name: "Guest" }, ctx);
	const { pi: workspace } = await thingsStore(server.host, ctx);
	const provider = await testModelProvider(server, { workspace, by }, ctx);
	const model = ids.model("faux-1");
	const session = await server.host.root(
		async (root) =>
			sessionOf(
				(
					await makeWorkspace(
						await root.get(Things, {}),
						SessionWorkspace,
						{
							workspace,
							name: "Budget",
							by: { kind: "person", person: by.person },
							input: { model: { provider, model, thinking: "off" } },
						},
						root,
					)
				).workspace,
			),
		ctx,
	);
	const conversation = ROOT_CONVERSATION;
	const key = provider + "/" + model;
	const other = { enabled: false, backgroundTokens: 400 };
	const original = {
		reserveTokens: 5000,
		modelOverrides: { other, [key]: { keepRecentTokens: 1000, backgroundTokens: 100 } },
	};
	const target = { model, provider, capacity: 100000, reserve: 5000, keepRecent: 1000, enabled: true, native: {reserve: 16384, backgroundTokens: 32768} };
	const budget = (revision: number, working = 60000): Budget => ({
		model,
		provider,
		revision,
		working,
		percent: 90,
		capacity: 100000,
		reserve: 5000,
		trigger: working * 0.9,
		backgroundTokens: 95001 - working * 0.9,
	});
	let row: Applied = { phase: "off", revision: 0 };
	let applied: CompactionSettings | null = original;
	let race: (() => Promise<void>) | undefined;
	const port: ApplyPort = {
		async read() {
			return { ...row, target: { ...target, own: JSON.stringify(applied) } };
		},
		async save(state) {
			const saved = transition(row, row, state);
			assert.ok(saved);
			row = saved;
			if (row.phase === "pending") await race?.();
		},
	};
	const denied = (error: unknown) => isChordError(error, "forbidden");
	for (const principal of [undefined, guest]) {
		await server.host.root(
			async (root) => {
				await assert.rejects(apply(server.host, session, conversation, 0, budget(1), port, root), denied);
			},
			ctx,
			{ principal },
		);
	}
	await server.host.root(
		async (root) => {
			const answer = (await root.get(SessionAccess, { session, callerKey: callerKey(by) })).answer.value!;
			const agent = withTicks(
				await root.get(AgentKind.contract, { workspace: session, thing: answer.agentThing }),
				"configure",
			)!;
			const read = async () =>
				(await until(agent.settings, () => true, root)).rows.find((r) => r.conversation === conversation)
					?.compaction;
			const write = async (compaction: CompactionSettings | null) => {
				await agent.setCompaction({ conversation, compaction }, root);
				applied = compaction;
			};
			const run = (revision: number, next: Budget | null) =>
				apply(server.host, session, conversation, revision, next, port, root);
			assert.equal(await read(), undefined);
			await assert.rejects(run(0, { ...budget(1), backgroundTokens: 999 }));
			assert.equal((await run(0, budget(1))).phase, "active");
			const configured = await read();
			assert.deepEqual(configured, {
				reserveTokens: 5000,
				modelOverrides: { other, [key]: { keepRecentTokens: 1000, backgroundTokens: 41001, reserveTokens: 5000 } },
			});
			applied = configured;
			await assert.rejects(run(0, null));
			await assert.rejects(run(1, { ...budget(2), provider: "other" }));
			target.enabled = false;
			await assert.rejects(run(1, budget(2)));
			target.enabled = true;
			assert.equal((await run(1, budget(2, 70000))).phase, "active");
			assert.equal((await read())?.modelOverrides?.[key]?.backgroundTokens, 32001);
			await write({ ...(await read()), backgroundTokens: 11 });
			assert.match((await run(2, null)).cause!, /unset/);
			assert.deepEqual(await read(), { ...original, backgroundTokens: 11 });

			await write(null);
			await run(3, budget(4));
			assert.equal((await run(4, null)).cause, undefined);
			assert.equal(await read(), null);
			await write(original);
			await run(5, budget(6));
			await write({ modelOverrides: { [key]: { backgroundTokens: 555 } } });
			assert.equal((await run(6, budget(7))).phase, "conflict");
			assert.equal((await run(7, null)).phase, "off");
			assert.deepEqual(await read(), applied);

			race = () => write({ enabled: false });
			assert.equal((await run(8, budget(9))).phase, "off");
			assert.deepEqual(await read(), { enabled: false });

			race = undefined;
			await write(original);
			await run(9, budget(10));
			applied = (await read())!;
			// A crash between saving the new intent and sending its native write must not orphan the old override.
			race = async () => {
				throw new Error("interrupted");
			};
			await assert.rejects(run(10, budget(11, 70000)), /interrupted/);
			race = undefined;
			await assert.rejects(run(11, budget(12)));
			assert.equal((await run(11, null)).phase, "off");
			assert.deepEqual(await read(), original);
			await write(null);
			const off = await apply(server.host, session, conversation, 12, null, port, root, "native");
			assert.equal(off.phase, "off");
			assert.deepEqual((await read())?.modelOverrides?.[key], {reserveTokens: 16384, backgroundTokens: 32768});
			const follow = await apply(server.host, session, conversation, 13, null, port, root, "follow");
			assert.equal(follow.follow, true);
			assert.equal(await read(), null);

			// The session moves to another model. The first try dies after the native write and before its record.
			await run(14, budget(15));
			applied = (await read())!;
			target.model = ids.model("faux-thinking");
			await agent.setModel({ conversation, model: { provider, model: target.model, thinking: "off" } }, root);
			const next = { ...budget(16), model: target.model };
			const save = port.save;
			port.save = async () => { throw new Error("interrupted"); };
			await assert.rejects(run(15, next), /interrupted/);
			port.save = save;
			assert.equal(row.budget?.model, model, "the old record stands until the move is confirmed");
			const both = await read();
			assert.deepEqual(both, { modelOverrides: { [`${provider}/${target.model}`]: { reserveTokens: 5000, backgroundTokens: 41001 } } });
			applied = both!;
			assert.equal((await run(15, next)).phase, "active");
			assert.deepEqual(await read(), both);
			applied = both!;
			await run(16, null);
			assert.equal(await read(), null, "removing it leaves nothing of either model");
		},
		ctx,
		{ principal: by },
	);
});
