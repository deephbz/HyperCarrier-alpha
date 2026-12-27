// A real disposable server, no worker process: the principal owns writes and current Read gates the owner query.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
	BACKGROUND_CONTEXT as ctx,
	epochOf,
	isChordError,
	type PiRoamPrincipal,
	sessionOf,
	until,
} from "@earendil-works/pi-roam/v1";
import { ServerRuntime } from "@earendil-works/pi-roam/v1/server";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	ids,
	owner,
	person,
	testServer,
	thingsStore,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import { Metrics, MetricsFeed } from "../contract.ts";

test("timeline follows owner and live session access; only the worker can feed its own originals", async (t) => {
	const server = await testServer(
		{ plugins: [import.meta.dirname + "/../.."] },
		ctx,
	);
	t.after(() => server.close(ctx));
	const admin = await owner(server, ctx);
	const guest = await person(server, { name: "Guest" }, ctx);
	const store = await thingsStore(server.host, ctx);
	const session = sessionOf(
		await store.makeWorkspace(
			{
				workspace: store.pi,
				kind: SessionWorkspace.name,
				name: "Signals",
				input: { shared: true, model: null, location: null },
				by: { kind: "person", person: admin.person },
			},
			ctx,
		),
	);
	await until(
		store.madePending,
		(rows) => rows.length === 0,
		within("session", ctx),
	);
	const worker = { kind: "worker", session } as const;
	const conversation = ids.conversation("1");
	const feed = (principal: PiRoamPrincipal) =>
		server.host.root(
			async (root) => {
				const report = await root.get(MetricsFeed, {});
				const bookmark = await report.bookmark({ conversation }, root);
				assert.ok(bookmark);
				const entry = ids.entry(2);
				return report.index(
					{
						conversation,
						generation: bookmark.generation,
						after: 0,
						through: entry,
						events: [{ entry, at: epochOf(Date.now()), kind: "error" }],
					},
					root,
				);
			},
			ctx,
			{ principal },
		);
	const missing = ids.session("missing");
	const read = (principal: PiRoamPrincipal) =>
		server.host.root(
			async (root) => {
				const view = await root.get(Metrics, {});
				return view.timeline({ sessions: [session, missing, session] }, root);
			},
			ctx,
			{ principal },
		);
	const denied = (e: unknown) => isChordError(e, "forbidden");
	await assert.rejects(feed(admin), denied);
	await assert.rejects(read(guest), denied);
	await assert.rejects(read(worker), denied);
	await feed(worker);
	await feed({ kind: "worker", session: missing });
	const { buckets, errors, errorsTruncated } = await read(admin);
	assert.equal(errorsTruncated, false);
	assert.deepEqual(errors, [
		{ session, conversation, entry: 2, at: buckets[0]?.at },
	]);
	assert.deepEqual(
		buckets.map((b) => [b.session, b.events]),
		[[session, 1]],
	);
	const runner = await (
		await server.host.registry(ServerRuntime, ctx)
	).value.runner(ctx);
	assert.deepEqual(Object.keys(runner!.state()), []);
});
