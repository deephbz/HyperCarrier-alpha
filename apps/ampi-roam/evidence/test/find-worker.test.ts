// One worker pass must match the original native-page scan, or return no progress at all.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
	BACKGROUND_CONTEXT as ctx,
	isChordError,
	type PiRoamPrincipal,
	sessionOf,
	until,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import type { ModelId } from "@earendil-works/pi-roam/v1/providers";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { AgentConversation, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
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
import type { ConversationView, EntryRecord } from "@earendil-works/pi-roam/v1/worker";
import { FindHistory } from "../find-contract.ts";
import { findPass } from "../find-worker.ts";
import { type Position, type ReadPage, scan } from "../scan.ts";

const target = { session: ids.session("first"), conversation: ids.conversation("9") };
const input = { query: "needle", through: ids.entry(4001) };
const page: ReadPage = async ({ maxEntry, limit }) => {
	const count = Math.min(limit, (maxEntry! + 1) / 2);
	const items = Array.from({ length: count }, (_, i) => {
		const id = maxEntry! - 2 * (count - 1 - i);
		return {
			id,
			conversationId: id <= 1001 ? 1 : 9,
			kind: "pi.user",
			model: [{ role: "user", content: id === 1001 ? "Needle" : "ordinary" }],
		};
	});
	return { items, more: items[0]!.id > 1 };
};
const failed = { stop: "failed", scanned: 0, hits: [] };

test("deep inherited hit and exclusive continuation match the original scan; counts are per pass", async () => {
	const signal = new AbortController().signal;
	let position: Position = { through: input.through, scanned: 0, hits: [] };
	const stop = await scan(target, input.query, position, page, signal, (p) => {
		position = p;
	});
	const result = await findPass(target, input, page, signal);
	assert.deepEqual(result, { stop, hits: position.hits, before: position.before, scanned: position.scanned });
	assert.deepEqual(result.hits[0]?.source, { ...target, origin: 1, entry: 1001 });
	assert.equal(result.scanned, 1981);
	const rest = await findPass(target, { ...input, before: result.before! }, page, signal);
	assert.deepEqual(rest, { stop: "start", scanned: 20, hits: [], before: 1 });
});

test("reject bad bounds before any page; discard complete pages on cancellation or loss of the next read", async () => {
	const controller = new AbortController();
	let reads = 0;
	const read: ReadPage = async (...args) => {
		reads++;
		return page(...args);
	};
	for (const bad of [
		{ query: " " },
		{ query: "x".repeat(161) },
		{ through: 0 },
		{ before: 4002 },
		{ before: 3.5 },
		{ through: 2 ** 53 },
		{ scanned: 200 },
		{ hits: [] },
	]) {
		assert.deepEqual(
			await findPass(target, { ...input, ...bad } as typeof input, read, controller.signal),
			failed,
		);
	}
	assert.equal(reads, 0);
	const interrupted: ReadPage = async (...args) => {
		if (reads === 1) throw new Error("lost Read");
		return read(...args);
	};
	assert.deepEqual(await findPass(target, input, interrupted, controller.signal), failed);
	assert.equal(reads, 1);
	const abort: ReadPage = async (...args) => {
		setImmediate(() => controller.abort());
		return read(...args);
	};
	assert.deepEqual(await findPass(target, input, abort, controller.signal), failed);
	assert.equal(reads, 2);
});

test("only the native conversation reader can find; live loss of Read closes an existing reference", async (t) => {
	const plugin = import.meta.dirname + "/../..";
	const server = await testServer({ plugins: [plugin, TEST_MODEL_PROVIDER] }, ctx);
	t.after(() => server.close(ctx));
	const admin = await owner(server, ctx);
	const guest = await person(server, { name: "Reader" }, ctx);
	const session = await server.host.root(async (root) => {
		const things = await root.get(Things, {});
		const workspace = await things.pi({}, root);
		const provider = await testModelProvider(
			server,
			{ workspace, by: admin, script: ["Unique needle"] },
			root,
		);
		const made = await makeWorkspace(
			things,
			SessionWorkspace,
			{
				workspace,
				name: "Find",
				by: { kind: "person", person: admin.person },
				input: { model: { provider, model: "faux-1" as ModelId, thinking: "off" }, location: null },
			},
			root,
		);
		return sessionOf(made.workspace);
	}, ctx);
	const address = { session, conversation: ROOT_CONVERSATION };
	const open = (principal: PiRoamPrincipal) =>
		server.host.root(
			async (root) => {
				await root.get(FindHistory, address);
			},
			ctx,
			{ principal },
		);
	const denied = (e: unknown) => isChordError(e, "forbidden");
	await assert.rejects(open(guest), denied);
	await assert.rejects(open({ kind: "worker", session }), denied);
	const through = await server.host.root(
		async (root) => {
			const feed = await root.get(AgentConversation, address);
			// Fill an older page without running agents. A revocation after page one must
			// discard the newer hit, not return it with a cursor that skipped older evidence.
			const sender = withTicks(feed, "send")!;
			for (let n = 0; n < 101; n++) {
				await sender.submit(
					{ parts: ["Chat"], to: "people", requestId: `chat-${n}`, whenBusy: "followUp" },
					root,
				);
			}
			await sender.submit({ parts: ["Answer"], requestId: "seed", whenBusy: "followUp" }, root);
			const view = (await until(
				withTicks(feed, "read")!.view,
				(v) => (v as ConversationView | null)?.entries.some((e) => e.kind === "pi.assistant") === true,
				root,
			)) as ConversationView;
			return view.entries.find((e: EntryRecord) => e.kind === "pi.assistant")!.id;
		},
		ctx,
		{ principal: admin },
	);
	const people = await thingsStore(server.host, ctx);
	await people.setOwner({ person: guest.person, owner: true }, ctx);
	await server.host.root(
		async (root) => {
			const ref = await root.get(FindHistory, address);
			const found = await withTicks(ref, "read")!.find({ query: "needle", through }, root);
			assert.equal(found.stop, "start");
			assert.ok(found.scanned > 100);
			assert.deepEqual(
				found.hits.map((h) => h.excerpt),
				["Unique needle"],
			);
			const wrong = await root.get(FindHistory, { ...address, conversation: ids.conversation("88") });
			assert.deepEqual(await withTicks(wrong, "read")!.find({ query: "needle", through }, root), failed);
			const feed = await root.get(AgentConversation, address);
			const reader = withTicks(feed, "read")!;
			let pages = 0;
			const interrupted = await findPass(
				address,
				{ query: "needle", through },
				async (query) => {
					pages++;
					const result = await reader.entries(query, root);
					if (pages === 1) {
						await people.setOwner({ person: guest.person, owner: false }, ctx);
						await Promise.all(
							[feed.state, ref.state].map((state) => until(state, (value) => value.kind === "failed", root)),
						);
					}
					return result;
				},
				new AbortController().signal,
			);
			assert.equal(pages, 2);
			assert.deepEqual(interrupted, failed);
		},
		ctx,
		{ principal: guest },
	);
	await assert.rejects(open(guest), denied);
});
