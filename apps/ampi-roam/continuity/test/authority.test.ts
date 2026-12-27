// Synthetic model rows and a disposable Pi Roam worker. Never read a real account or submit a generation.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
	BACKGROUND_CONTEXT as ctx,
	ChordError,
	isChordError,
	type PiRoamPrincipal,
	until,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { ModelProvider } from "@earendil-works/pi-roam/v1/providers";
import {
	ids,
	owner,
	person,
	ROOT_CONVERSATION as key,
	TEST_MODEL_PROVIDER,
	testHarness,
	testServer,
} from "@earendil-works/pi-roam/v1/testing";
import { type Holding, interfaceSlot, type KnownSettings } from "@earendil-works/pi-roam/v1/worker/harness";
import { capacityOf, project, targetOf } from "../authority.ts";
import { compile } from "../compile.ts";
import { BudgetStatus, BudgetWriter, type Stored } from "../contract.ts";
import { transition } from "../ledger.ts";

const model = ids.model("deepseek-flash");
const provider = "account-a";
const target = { model, provider, capacity: 128000, reserve: 8192, keepRecent: 20000, enabled: true };
const budget = compile(target, { working: 64000, percent: 90 }, 1);
const active: Stored = { phase: "active", revision: 1, budget };
test("a namesake, stale grant, ambiguous catalog or offline provider never proves capacity", () => {
	const state = { value: { kind: "live" } };
	const rows = [{ model, contextWindow: target.capacity }];
	const item = {
		thing: provider,
		kind: "pi.providers.deepseek",
		granted: new Set(["use"]),
		ref: {
			state,
			granted: new Set(["use"]),
			info: { value: { status: "signedIn", catalog: { kind: "listed" } } },
			models: { value: { rows, moreAfter: false } },
		},
	};
	const held = {
		here: { state },
		agent: { state },
		things: new Map([[interfaceSlot(ModelProvider.name, "providers"), [item]]]),
	} as unknown as Holding;
	// The first catalog refresh may race the provider's initial watch.
	const ready = item.ref.models;
	item.ref.models = { get value(): never { throw new ChordError({ code: "not_ready", message: "awaiting first watch" }); } };
	assert.equal(capacityOf(held, provider, model, "providers"), undefined);
	item.ref.models = { get value(): never { throw new Error("unexpected provider failure"); } };
	assert.throws(() => capacityOf(held, provider, model, "providers"), /unexpected provider failure/);
	item.ref.models = ready;
	assert.equal(capacityOf(held, provider, model, "providers"), target.capacity);
	assert.equal(capacityOf(held, "account-b", model, "providers"), undefined);
	// No vendor or model list: any listed model of any provider kind counts.
	item.kind = "pi.providers.compatible";
	assert.equal(capacityOf(held, provider, model, "providers"), target.capacity);
	assert.equal(capacityOf(held, provider, "unlisted", "providers"), undefined);
	rows.push(rows[0]!);
	assert.equal(capacityOf(held, provider, model, "providers"), undefined);
	rows.pop();
	item.ref.granted.clear();
	assert.equal(capacityOf(held, provider, model, "providers"), undefined);
	item.ref.granted.add("use");
	state.value.kind = "failed";
	assert.equal(capacityOf(held, provider, model, "providers"), undefined);
});

test("worker requires actual applied override, matching choice and native safety", () => {
	const override = { backgroundTokens: budget.backgroundTokens };
	const compaction = {
		reserveTokens: target.reserve,
		keepRecentTokens: target.keepRecent,
		enabled: true,
		modelOverrides: { [provider + "/" + model]: override },
	};
	const agent = { model: { provider, modelId: model }, compaction };
	const choice = { model: { provider, model }, compaction: structuredClone(compaction) };
	const settings = {
		known: true,
		ended: false,
		main: key,
		conversations: new Map([[key, choice]]),
	} as unknown as KnownSettings;
	const facts = () => targetOf(key, settings, undefined, agent, target.capacity);
	const read = () => project(active, facts());
	assert.equal(read().applied, true);
	const fresh = { ...settings, model: choice.model, conversations: new Map() } as unknown as KnownSettings;
	assert.equal(targetOf(key, fresh, undefined, agent, target.capacity)?.provider, provider);
	assert.equal(targetOf("91" as typeof key, fresh, undefined, agent, target.capacity), undefined);
	assert.equal(project({ ...active, phase: "pending" }, facts()).applied, false);
	assert.equal(project(active, { ...facts()!, capacity: 100000 }).applied, false);
	override.backgroundTokens++;
	assert.equal(read().ready, false);
	choice.compaction = structuredClone(compaction);
	assert.equal(read().applied, false);
	override.backgroundTokens--;
	compaction.enabled = false;
	choice.compaction = structuredClone(compaction);
	assert.equal(read().applied, false);
	assert.equal(read().target?.enabled, false);
	choice.model.provider = "account-b";
	assert.equal(facts(), undefined);
});

test("the ledger compares and sets on everything but the live target", () => {
	const pending: Stored = { ...active, phase: "pending", baseline: "old" };
	assert.equal(transition(pending, { ...pending, baseline: "changed" }, active), undefined);
	const enabled = transition(pending, { ...pending, target }, { ...active, target })!;
	assert.deepEqual(enabled, active);
	assert.equal(transition(enabled, pending, active), undefined);
});

test(
	"worker ledger is server-write only; live snapshots survive restart and reject a false provider",
	{ timeout: 25000 },
	async (t) => {
		const plugin = import.meta.dirname + "/../..";
		const server = await testServer({ plugins: [plugin, TEST_MODEL_PROVIDER] }, ctx);
		t.after(() => server.close(ctx));
		const admin = await owner(server, ctx);
		const guest = await person(server, { name: "Visitor" }, ctx);
		const h = await testHarness(server, { plugins: [plugin], settings: "agent thing" }, ctx);
		try {
			const address = { session: h.session, conversation: key };
			const writer = (principal: PiRoamPrincipal) =>
				h.host.root(
					async (root) => {
						const w = await root.get(BudgetWriter, address);
						return w.read({}, root);
					},
					ctx,
					{ principal },
				);
			const snapshot = (principal: PiRoamPrincipal) =>
				h.host.root(
					async (root) => {
						const status = withTicks(await root.get(BudgetStatus, address), "read")!;
						return until(status.snapshot, (s) => s.revision === 1, root);
					},
					ctx,
					{ principal },
				);
			const blocked = (e: unknown) => isChordError(e, "forbidden");
			await assert.rejects(writer(admin), blocked);
			await assert.rejects(writer({ kind: "worker", session: h.session }), blocked);
			await assert.rejects(snapshot(guest), blocked);
			await h.host.root(
				async (root) => {
					const w = await root.get(BudgetWriter, address);
					const expected = await w.read({}, root);
					assert.equal(expected.target, undefined);
					const state: Stored = { ...active, phase: "pending" };
					const results = await Promise.all([
						w.save({ expected, state }, root),
						w.save({ expected, state }, root),
					]);
					assert.deepEqual(results.sort(), [false, true]);
					assert.equal(await w.save({ expected: state, state: active }, root), true);
				},
				ctx,
				{ principal: { kind: "server" } },
			);
			const shown = await snapshot(admin);
			assert.equal(shown.ready, false);
			assert.equal(shown.applied, false);
			await h.restart(ctx);
			assert.deepEqual(await writer({ kind: "server" }), active);
			assert.deepEqual(await snapshot(admin), shown);
		} finally {
			await h.close(ctx);
		}
	},
);
