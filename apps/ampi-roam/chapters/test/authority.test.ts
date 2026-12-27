// Exercise owner -> server -> real worker -> scripted faux provider. No production credentials.
import assert from "node:assert/strict";
import test from "node:test";
import {
	BACKGROUND_CONTEXT as base,
	isChordError,
	sessionOf,
	until,
	withAbortSignal,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { inputAuthor } from "@earendil-works/pi-roam/v1/harness";
import { callerKey, SessionAccess } from "@earendil-works/pi-roam/v1/server";
import { AgentConversation, AgentKind, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	ids,
	owner,
	person,
	ROOT_CONVERSATION as conversation,
	TEST_MODEL_PROVIDER,
	testModelProvider,
	testServer,
	thingsStore,
} from "@earendil-works/pi-roam/v1/testing";
import type { ConversationView } from "@earendil-works/pi-roam/v1/worker";
import { ChapterBuild, ChapterReader, ChapterWriter, type Preview } from "../contract.ts";
import { offered } from "./offered.ts";

test("only the owner can request a window; replay, concurrent delivery and failed rebuild preserve the accepted receipt", async (t) => {
	const ctx = withAbortSignal(AbortSignal.any([t.signal, AbortSignal.timeout(90_000)]), base);
	const server = await testServer({ plugins: [import.meta.dirname + "/../..", TEST_MODEL_PROVIDER] }, ctx);
	t.after(() => server.close(base));
	const by = await owner(server, ctx);
	const guest = await person(server, { name: "Outsider" }, ctx);
	const store = await thingsStore(server.host, ctx);
	const workspace = store.pi;
	const seed = await testModelProvider(server, { workspace, by, name: "Seed", script: ["Charts ready."] }, ctx);
	const model = { provider: seed, model: ids.model("faux-1"), thinking: "off" } as const;
	const session = sessionOf(
		await store.makeWorkspace(
			{
				kind: SessionWorkspace.name,
				workspace,
				name: "Charts",
				by: { kind: "person", person: by.person },
				input: { model, location: null },
			},
			ctx,
		),
	);
	const address = { session, conversation };
	const viewer = await person(server, { name: "Reader", in: [session], role: "viewer" }, ctx);
	const forbidden = (error: unknown) => isChordError(error, "forbidden");
	await assert.rejects(
		server.host.root(
			async (root) => {
				await root.get(ChapterBuild, {});
			},
			ctx,
			{ principal: viewer },
		),
		forbidden,
	);
	await assert.rejects(
		server.host.root(
			async (root) => {
				await root.get(ChapterReader, address);
			},
			ctx,
			{ principal: guest },
		),
		forbidden,
	);
	await assert.rejects(
		server.host.root(
			async (root) => {
				await root.get(ChapterWriter, address);
			},
			ctx,
			{ principal: by },
		),
		forbidden,
	);

	await server.host.root(
		async (root) => {
			const feed = withTicks(await root.get(AgentConversation, address), "send", "read")!;
			const quote = "Keep charts private.";
			await feed.submit({ parts: [quote], requestId: "charts", whenBusy: "followUp" }, root);
			const view = (await until(
				feed.view,
				(raw) => {
					const current = raw as ConversationView | null;
					return current?.entries.some((entry) => entry.kind === "pi.assistant") === true;
				},
				root,
			)) as ConversationView;
			const input = view.entries.find((entry) => inputAuthor(entry)?.kind === "person");
			assert.ok(input);
			const id = String(input.id);
			const claim = { text: quote, cites: [{ id, quote }] };
			const reply = JSON.stringify({
				goal: claim,
				now: claim,
				points: [],
				chapters: [{ label: "Privacy", firstId: id, closed: false, summary: { scope: claim, bullets: [] } }],
			});
			const access = (await root.get(SessionAccess, { session, callerKey: callerKey(by) })).answer.value!;
			const agent = withTicks(
				await root.get(AgentKind.contract, { workspace: session, thing: access.agentThing }),
				"configure",
			)!;
			const select = async (name: string, text: string) => {
				const provider = await testModelProvider(server, { workspace, by, name, script: [text] }, root);
				await agent.setModel({ conversation, model: { ...model, provider } }, root);
				return provider;
			};
			const provider = await select("Archive", reply);
			const command = await root.get(ChapterBuild, {});
			const read = withTicks(await root.get(ChapterReader, address), "read")!;
			const preview = offered(await command.preview(address, root));
			assert.equal(preview.provider, provider);
			assert.equal(preview.model, model.model);
			assert.equal(preview.count, 2);
			assert.equal(preview.revision, 0);
			assert.equal(read.snapshot.value, null);
			const request = ({ provider, model, through, fingerprint, revision }: Preview, rebuild = false) => ({
				...address,
				requestId: crypto.randomUUID(),
				provider,
				model,
				through,
				fingerprint,
				revision,
				rebuild,
			});
			const press = request(preview);
			assert.equal((await command.build({ ...request(preview), model: "faux-thinking" }, root)).status, "stale");
			assert.equal((await command.build({ ...request(preview), through: preview.through + 1 }, root)).status, "stale");
			assert.equal((await command.build({ ...request(preview), fingerprint: "0".repeat(64) }, root)).status, "stale");
			assert.equal(read.snapshot.value, null);
			const deliveries = await Promise.all([command.build(press, root), command.build(press, root)]);
			assert.ok(
				deliveries.some((result) => result.status === "done"),
				JSON.stringify(deliveries),
			);
			const accepted = await command.build(press, root);
			assert.deepEqual(accepted, { status: "done", revision: 1 });
			const published = await until(read.snapshot, (s) => s?.status === "done", root);
			assert.ok(published?.receipt);
			const receipt = structuredClone(published.receipt);
			assert.equal(receipt.session, session + "/" + conversation);
			assert.equal(receipt.builds.length, 1);
			assert.equal(receipt.builds[0]!.calls, 1);
			assert.equal(receipt.builds[0]!.windows, 1);
			assert.deepEqual(receipt.goal.cites, claim.cites);
			assert.deepEqual(Object.entries(published.origins), [[id, conversation]]);
			assert.equal(published.requestId, press.requestId);
			assert.equal((await command.build(request(preview), root)).status, "stale");
			const again = offered(await command.preview(address, root));
			assert.equal(again.revision, 1);
			assert.equal(again.through, preview.through, "chapter calls must not append conversation messages");

			await select("Rejected", "not JSON");
			const next = offered(await command.preview(address, root));
			assert.notEqual(next.provider, provider);
			const rebuild = request(next, true);
			const failed = await command.build(rebuild, root);
			assert.deepEqual(failed, { status: "failed", revision: 2 });
			assert.deepEqual(await command.build(rebuild, root), failed);
			const retained = await until(read.snapshot, (s) => s?.status === "failed", root);
			assert.deepEqual(retained?.receipt, receipt);
			assert.equal(retained?.requestId, rebuild.requestId);
			assert.equal(offered(await command.preview(address, root)).revision, 2);
		},
		ctx,
		{ principal: by },
	);
	await server.host.root(
		async (root) => {
			const reader = await root.get(ChapterReader, address);
			assert.equal(withTicks(reader, "read")!.snapshot.value?.receipt?.chapters[0]?.label, "Privacy");
			await store.unsetRole({ workspace: session, party: { kind: "person", person: viewer.person } }, root);
			await until(reader.state, (state) => state.kind === "failed", root);
		},
		ctx,
		{ principal: viewer },
	);
	assert.equal(server.errors.length, 0);
});
