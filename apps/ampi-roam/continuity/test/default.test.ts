// Live, disposable server and worker. No remote deployment, real accounts, model requests or agent content.
import assert from "node:assert/strict";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as ctx, isChordError, until, withTicks, withAbortSignal } from "@earendil-works/pi-roam/v1";
import { ServerCommands } from "@earendil-works/pi-roam/v1/server";
import { builtInPlugin, owner, person, TEST_MODEL_PROVIDER, testServer, testHarness, ROOT_CONVERSATION } from "@earendil-works/pi-roam/v1/testing";
import { DEFAULT_COMPACTION_POLICY, fauxAssistantMessage } from "@earendil-works/pi-roam/v1/worker";
import { HarnessSettings } from "@earendil-works/pi-roam/v1/worker/harness";
import { defaultBudget, inheritedState, overridesFor, protectChoice } from "../default.ts";
import { policy } from "../../compact/worker.ts";
import { BudgetStatus, BudgetControl } from "../contract.ts";
import { PROMPT } from "../prompt.ts";

test("the native background threshold preserves AmPi's default without a second settings contributor", () => {
	assert.equal(DEFAULT_COMPACTION_POLICY.backgroundTokens, 32_768);
});

test("server default is owner-only, compare-and-set", async t => {
	const plugin = import.meta.dirname + "/../..";
	const server = await testServer({ plugins: [plugin, TEST_MODEL_PROVIDER] }, ctx);
	t.after(() => server.close(ctx));
	const admin = await owner(server, ctx);
	const guest = await person(server, { name: "Visitor" }, ctx);
	const control = async (principal: typeof admin) => (await server.client(principal, ctx)).get(BudgetControl, {}, ctx);
	await assert.rejects(control(guest), e => isChordError(e, "forbidden"));
	const command = (await server.host.registry(ServerCommands, ctx)).value.get("ampi-budget-default")!;
	assert.deepEqual(await command.run(ctx), { ok: true, working: 0, revision: 0 });
	assert.deepEqual(await command.run(ctx, -1), { ok: false });
	assert.deepEqual(await command.run(ctx, 400_000), { ok: true, working: 400_000, revision: 1 });
	assert.deepEqual(await command.run(ctx, 400_000), { ok: true, working: 400_000, revision: 1 });
	const adminControl = await control(admin);
	assert.equal(await adminControl.setDefault({ working: 300_000, revision: 0 }, ctx), false);
	assert.equal(await adminControl.setDefault({ working: 300_000, revision: 1 }, ctx), true);
	assert.deepEqual(await command.run(ctx), { ok: true, working: 300_000, revision: 2 });
});


test("a running worker follows the server default, for any model, without rewriting the agent", async t => {
	const plugin = import.meta.dirname + "/../..";
	const server = await testServer({ plugins: [plugin, TEST_MODEL_PROVIDER] }, ctx);
	t.after(() => server.close(ctx));
	const admin = await owner(server, ctx);
	const command = (await server.host.registry(ServerCommands, ctx)).value.get("ampi-budget-default")!;
	await command.run(ctx, 400_000);
	const h = await testHarness(server, { plugins: [plugin, builtInPlugin("providers")], settings: "agent thing" }, ctx);
	try {
		const root = await (await h.harness(ctx)).durable.root(ctx);
		const { provider, modelId } = (await root.agent(ctx)).model!;
		const key = provider + "/" + modelId;
		const run = await h.host.registry(HarnessSettings, ctx);
		const check = withAbortSignal(AbortSignal.timeout(6500), ctx);
		await h.host.root(async call => {
			const ref = withTicks(await call.get(BudgetStatus, {session: h.session, conversation: ROOT_CONVERSATION}), "read")!;
			const small = await until(ref.snapshot, s => s.serverDefault?.working === 400_000, call);
			assert.equal(small.applied, false);
			assert.equal(run.value.compaction ?? null, null);
			let summaries = 0;
			h.respond(Array.from({length: 10}, () => (context: object) => {
				if (JSON.stringify(context).includes(JSON.stringify(PROMPT).slice(1, -1))) {
					summaries++;
					return fauxAssistantMessage("scripted summary");
				}
				return fauxAssistantMessage("ok");
			}));
			for (const working of [45_000, 35_000]) {
				await command.run(call, working);
				const status = await until(ref.snapshot, s => s.budget?.working === working && s.applied, call);
				assert.equal(status.inherited, true);
				assert.equal(status.budget?.percent, 100);
				assert.deepEqual(run.value.compaction?.modelOverrides?.[key], {reserveTokens: 80_000, backgroundTokens: 48_001-working});
				assert.equal((await root.agent(ctx)).compaction, undefined);
				if (working === 45_000) {
					await h.ask("a".repeat(70_000), call);
					await h.ask("b".repeat(78_000), call);
				}
				await h.ask("next", call);
				// A background compaction runs on after the answer.
				const { durable } = await h.harness(call);
				for (const { record } of (await durable.inspect(call)).tasks)
					if (record.kind === "pi.compaction") await durable.waitForTask(record.id, call);
				assert.equal(summaries, working === 45_000 ? 0 : 1);
			}
			await command.run(call, 0);
			await until(ref.snapshot, s => s.serverDefault?.working === 0 && !s.applied, call);
			assert.equal(run.value.compaction ?? null, null);
		}, check, { principal: admin });
	} finally { await h.close(ctx); }
});


test("400k: own choice beats default, which beats native, without shrinking small windows", () => {
	const settings = { revision: 4, working: 400_000 };
	const models = ["claude-fable-5-2", "claude-opus-5-5", "gpt-example"].map(model => ({ provider: "held", model, capacity: 1_000_000 }));
	const overrides = overridesFor(models, settings);
	const initial = { phase: "off" as const, revision: 0 };
	const optOut = { phase: "off" as const, revision: 1 };
	for (const m of models) {
		const key = "held/" + m.model;
		const target = { ...m, enabled: true, keepRecent: 20_000, reserve: 80_000 };
		const budget = defaultBudget(m, settings)!;
		assert.deepEqual(overrides[key], { reserveTokens: 80_000, backgroundTokens: 520_001 });
		assert.deepEqual([budget.working, budget.percent, budget.trigger], [400_000, 100, 400_000]);
		assert.equal(defaultBudget({...m, capacity: 200_000}, settings), undefined);
		assert.equal(defaultBudget({...m, capacity: 479_999}, settings), undefined);
		assert.equal(defaultBudget(m, {...settings, working: 0}), undefined);
		assert.deepEqual(inheritedState(initial, settings, target, 520_001)?.budget, budget);
		assert.equal(inheritedState(optOut, settings, target, 520_001), undefined);
		assert.equal(inheritedState({phase: "active", revision: 1, budget}, settings, target, 520_001), undefined);
		assert.equal(inheritedState(initial, settings, target, 999), undefined);
		const exact = {reserveTokens: 16_384, backgroundTokens: 32_768};
		const own = {modelOverrides: {[key]: exact}};
		protectChoice(overrides, optOut, key, own);
		const agent = { model: {provider:m.provider, modelId: m.model}, compaction: own };
		const actual = policy({modelOverrides: overrides}, agent);
		assert.equal(actual.reserveTokens, exact.reserveTokens);
		assert.equal(actual.backgroundTokens, exact.backgroundTokens);
		assert.equal(overrides[key].reserveTokens, 80_000, "same-model sibling still inherits");
		protectChoice(overrides, optOut, key);
		assert.equal(overrides[key], undefined, "do not override pre-default Native");
	}
});

test("a small default installs the requested trigger, down to the smallest workable one", () => {
	const model = { provider: "held", model: "claude-fable-5-2", capacity: 1_000_000 };
	const settings = { revision: 2, working: 30_000 };
	const target = { ...model, keepRecent: 20_000, reserve: 80_000, enabled: true };
	const override = overridesFor([model], settings)["held/claude-fable-5-2"]!;
	assert.equal(override.backgroundTokens, 890_001);
	const state = { phase: "off" as const, revision: 0 };
	const row = inheritedState(state, settings, target, override.backgroundTokens);
	assert.equal(row?.budget?.trigger, 30_000);
	assert.equal(defaultBudget(model, { ...settings, working: 24_096 }, 20_000), undefined);
});
