// Purpose: the worker's owner-message seek (OwnerSeek, evidence/find-worker.ts seekPass). It finds the nearest owner
// message past an entry within its bound, says "more" with a resumable entry at the bound and "none" at the history's
// edge, never claims over entries it did not see, and admits only people with Read, as Find.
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
} from "@earendil-works/pi-roam/v1/testing";
import type { ConversationView, EntryRecord } from "@earendil-works/pi-roam/v1/worker";
import { ownerInput } from "../assessment.ts";
import { OwnerSeek, seekLimits } from "../find-contract.ts";
import { seekPass } from "../find-worker.ts";
import { project } from "../projection.ts";
import type { ReadPage } from "../scan.ts";

const target = { session: ids.session("long"), conversation: ids.conversation("2") };
const LAST = 3000;
const signal = new AbortController().signal;
/** A result without its page, for comparison. */
const brief = (result: object) => {
	const { page: _page, ...rest } = result as { page?: unknown };
	return rest;
};

/** Entries 1..LAST of agent steps, owner messages at `owners`; Durable's page shape, oldest first either way. */
function history(owners: readonly number[]) {
	const all = Array.from({ length: LAST }, (_, i) => {
		const id = i + 1;
		return owners.includes(id)
			? { id, conversationId: 2, kind: "pi.user", model: [{ role: "user", content: `Ask ${id}` }] }
			: {
					id,
					conversationId: 2,
					kind: "pi.assistant",
					model: [{ role: "assistant", stopReason: "toolUse", content: [{ type: "text", text: `Step ${id}` }] }],
				};
	});
	const reads: number[] = [];
	const read: ReadPage = async (query) => {
		reads.push(query.maxEntry ?? query.minEntry!);
		assert.ok(query.limit <= 100, "within EntriesQuery's limit");
		const descending = query.order === "descending";
		const pool = all.filter((e) => (descending ? e.id <= query.maxEntry! : e.id >= query.minEntry!));
		const items = descending ? pool.slice(-query.limit) : pool.slice(0, query.limit);
		return { items, more: pool.length > query.limit } as Awaited<ReturnType<ReadPage>>;
	};
	return { read, reads };
}

test("finds the nearest owner message past the entry, either way, one page of 100 per read", async () => {
	const { read, reads } = history([990, 1290]);
	const older = await seekPass(target, { direction: "older", from: ids.entry(1261) }, read, signal);
	assert.deepEqual(brief(older), { kind: "found", entry: 990, scanned: 271, anchor: 1063 });
	// The page it was found in, as read: oldest first, ending at its anchor, so the client shows it without a read.
	const page = (older as { page: { items: { id: number }[]; more: boolean } }).page;
	assert.deepEqual([page.items[0]!.id, page.items.at(-1)!.id, page.more], [964, 1063, true]);
	assert.deepEqual(reads, [1261, 1162, 1063], "3 windows: 99 new entries each, the anchor carried");
	assert.deepEqual(brief(await seekPass(target, { direction: "newer", from: ids.entry(990) }, read, signal)), {
		kind: "found",
		entry: 1290,
		scanned: 300,
		anchor: 1287,
	});
	// The anchor itself never counts, even when it is an owner message.
	assert.deepEqual(brief(await seekPass(target, { direction: "older", from: ids.entry(1290) }, read, signal)), {
		kind: "found",
		entry: 990,
		scanned: 300,
		anchor: 993,
	});
});

test("at its bound it says more, with the entry to continue from; at the edge it says none", async () => {
	const { read, reads } = history([100]);
	const bound = seekLimits.pages * seekLimits.pageSize;
	assert.equal(bound, 2000);
	const first = await seekPass(target, { direction: "older", from: ids.entry(2900) }, read, signal);
	assert.deepEqual(first, { kind: "more", from: ids.entry(920), scanned: 1980 }, "20 reads of 99 new entries");
	assert.equal(reads.length, 20);
	assert.deepEqual(brief(await seekPass(target, { direction: "older", from: ids.entry(920) }, read, signal)), {
		kind: "found",
		entry: 100,
		scanned: 820,
		anchor: 128,
	});
	// A caller's budget: 990 entries this call, resumable from the last one examined.
	assert.deepEqual(await seekPass(target, { direction: "older", from: ids.entry(2900), max: 990 }, read, signal), {
		kind: "more",
		from: ids.entry(1910),
		scanned: 990,
	});
	assert.deepEqual(await seekPass(target, { direction: "newer", from: ids.entry(100), max: 2000 }, read, signal), {
		kind: "more",
		from: ids.entry(2080),
		scanned: 1980,
	});
	assert.deepEqual(await seekPass(target, { direction: "newer", from: ids.entry(2080) }, read, signal), {
		kind: "none",
		scanned: 920,
	});
	assert.deepEqual(await seekPass(target, { direction: "older", from: ids.entry(99) }, read, signal), {
		kind: "none",
		scanned: 98,
	});
});

test("never claims over entries it did not see: bad queries, skipped pages, lost reads and cancellation fail", async () => {
	const { read } = history([10]);
	let reads = 0;
	const counted: ReadPage = async (...args) => {
		reads++;
		return read(...args);
	};
	for (const bad of [{ from: 0 }, { from: 2.5 }, { max: 0 }, { max: 2001 }, { direction: "back" }]) {
		assert.deepEqual(
			await seekPass(target, { direction: "older", from: ids.entry(500), ...bad } as never, counted, signal),
			{
				kind: "failed",
			},
		);
	}
	assert.equal(reads, 0);
	// A page that does not end at the anchor (another branch, a gap) fails instead of skipping entries.
	const shifted: ReadPage = async (query, s) => {
		const page = await read(query, s);
		return { ...page, items: page.items.slice(0, -1) };
	};
	assert.deepEqual(await seekPass(target, { direction: "older", from: ids.entry(500) }, shifted, signal), {
		kind: "failed",
	});
	let calls = 0;
	const lost: ReadPage = async (query, s) => {
		if (++calls === 2) throw new Error("Read unavailable");
		return read(query, s);
	};
	assert.deepEqual(await seekPass(target, { direction: "older", from: ids.entry(500) }, lost, signal), {
		kind: "failed",
	});
	const controller = new AbortController();
	const cancelled: ReadPage = async (query, s) => {
		controller.abort();
		return read(query, s);
	};
	assert.deepEqual(await seekPass(target, { direction: "older", from: ids.entry(500) }, cancelled, controller.signal), {
		kind: "failed",
	});
});

test("on a real worker: finds the owner's earlier input past other entries; only people with Read may seek", async (t) => {
	const plugin = import.meta.dirname + "/../..";
	const server = await testServer({ plugins: [plugin, TEST_MODEL_PROVIDER] }, ctx);
	t.after(() => server.close(ctx));
	const admin = await owner(server, ctx);
	const guest = await person(server, { name: "Guest" }, ctx);
	const session = await server.host.root(async (root) => {
		const things = await root.get(Things, {});
		const workspace = await things.pi({}, root);
		const provider = await testModelProvider(server, { workspace, by: admin, script: ["First answer"] }, root);
		const made = await makeWorkspace(
			things,
			SessionWorkspace,
			{
				workspace,
				name: "Seek",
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
				await root.get(OwnerSeek, address);
			},
			ctx,
			{ principal },
		);
	const denied = (e: unknown) => isChordError(e, "forbidden");
	await assert.rejects(open(guest), denied);
	await assert.rejects(open({ kind: "worker", session }), denied);
	await server.host.root(
		async (root) => {
			const feed = await root.get(AgentConversation, address);
			const sender = withTicks(feed, "send")!;
			const reader = withTicks(feed, "read")!;
			await sender.submit({ parts: ["First ask"], requestId: "ask", whenBusy: "followUp" }, root);
			await until(
				reader.view,
				(v) => (v as ConversationView | null)?.entries.some((e) => e.kind === "pi.assistant") === true,
				root,
			);
			// More than a page of entries after it that are not owner messages: chat to the people here.
			for (let n = 0; n < 120; n++)
				await sender.submit({ parts: [`Chat ${n}`], to: "people", requestId: `chat-${n}`, whenBusy: "followUp" }, root);
			const view = (await until(
				reader.view,
				(v) => ((v as ConversationView | null)?.entries.length ?? 0) > 0,
				root,
			)) as ConversationView;
			const newest = view.entries.at(-1)!.id;
			// The answer the seek must give, read through the same native pages.
			const all: EntryRecord[] = [];
			let before: EntryRecord["id"] | undefined = newest;
			while (before !== undefined) {
				const page = await reader.entries({ maxEntry: before, order: "descending", limit: 100 }, root);
				const items = page.items as EntryRecord[];
				all.unshift(...items.filter((e) => !all.some((a) => a.id === e.id)));
				before = page.more ? items[0]!.id : undefined;
			}
			const owners = all.filter((e) => ownerInput(project(address, e))).map((e) => e.id);
			assert.ok(owners.length >= 1 && newest - owners.at(-1)! > 100, "the owner's input lies more than a page back");
			const ref = await root.get(OwnerSeek, address);
			const seek = withTicks(ref, "read")!;
			const found = await seek.seek({ direction: "older", from: newest }, root);
			assert.equal(found.kind, "found");
			assert.equal((found as { entry: number }).entry, owners.at(-1));
			assert.deepEqual(await seek.seek({ direction: "newer", from: owners.at(-1)! }, root), {
				kind: "none",
				scanned: all.filter((e) => e.id > owners.at(-1)!).length,
			});
			const wrong = await root.get(OwnerSeek, { ...address, conversation: ids.conversation("88") });
			assert.deepEqual(await withTicks(wrong, "read")!.seek({ direction: "older", from: newest }, root), {
				kind: "failed",
			});
		},
		ctx,
		{ principal: admin },
	);
});
