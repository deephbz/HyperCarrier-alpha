// Real machine access and signed transfer against an isolated home, not files from the developer's machine.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as context, until } from "@earendil-works/pi-roam/v1";
import { type MachineId, ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import { Files } from "@earendil-works/pi-roam/v1/files";
import { OneThing } from "@earendil-works/pi-roam/v1/server";
import { SignIns } from "@earendil-works/pi-roam/v1/server/sign-in";
import { owner, testServer, thingsStore, within } from "@earendil-works/pi-roam/v1/testing";
import { delivery, prepare } from "../feedback.ts";
import { bounded, loadReport, maxBytes } from "../report.ts";

test("reject truncated, over-limit, growing, binary and malformed UTF-8 snapshots", async () => {
	for (const [data, size] of [
		["small", 6],
		["long", 2],
		["a", maxBytes + 1],
		["a\0", 2],
		[new Uint8Array([255]), 1],
	] as const)
		await assert.rejects(bounded(new Response(data), size));
});

test("signed Roam file transfer: static preview, byte provenance, exact quote, no URL in feedback", async (t) => {
	const server = await testServer({}, context);
	t.after(() => server.close(context));
	const by = await owner(server, context);
	const workspace = (await thingsStore(server.host, context)).pi;
	const { machine, signIn } = await server.host.root(async (ctx) => {
		const device = await ctx.get(OneThing, { kind: ThisDevice.name });
		const machine = (await until(device.thing, (id) => id !== "", within("machine", ctx))) as MachineId;
		const { signIn } = await (await ctx.get(SignIns, {})).issue(
			{ person: by.person, name: by.name, provider: "test", subject: by.person, label: "test", kind: "browser" },
			ctx,
		);
		return { machine, signIn };
	}, context);
	const path = join(server.home, "report.rendered.html");
	const md = join(server.home, "notes.md");
	const html = `<script>throw new Error()</script>\r\n<h1>Baseline</h1>${" ".repeat(1024 * 1024)}`;
	const markdown = "\uFEFF# Test\r\n";
	await Promise.all([writeFile(path, html), writeFile(md, markdown)]);
	const origin = `http://127.0.0.1:${server.port}`;
	await server.host.root(
		async (ctx) => {
			const files = await ctx.get(Files, { workspace, machine });
			const report = await loadReport(files, path, ctx, origin);
			assert.equal(report.viewer, "pi.files.page");
			const { url } = await files.page({ path }, ctx);
			const response = await fetch(new URL(url, origin));
			assert.equal(response.status, 200);
			const csp = response.headers.get("content-security-policy") ?? "";
			assert.match(csp, /default-src 'none'/);
			assert.match(csp, /sandbox/);
			assert.doesNotMatch(csp, /allow-scripts|script-src/);
			await response.body?.cancel();
			const snapshot = report.snapshot;
			assert.ok(snapshot);
			assert.equal(snapshot.digest, createHash("sha256").update(html).digest("hex"));
			const start = snapshot.source.indexOf("Baseline");
			const source = { session: "review", conversation: "1", path: report.entry.path, machine };
			const pinned = prepare(source, snapshot, { start, end: start + 8 }, "Clarify")!;
			const [, line] = pinned.text.split("\n");
			assert.deepEqual(JSON.parse(line!), {
				...source,
				sha256: snapshot.digest,
				rangeUtf16LF: [start, start + 8],
				quote: "Baseline",
			});
			assert.equal(delivery(pinned, "review", "1", { machine, path: md }), undefined);
			assert.equal(delivery(pinned, "review", "1", { machine: "another", path }), undefined);
			const notes = await loadReport(files, md, ctx, origin);
			assert.equal(notes.viewer, "pi.files.markdown");
			assert.equal(notes.snapshot?.digest, createHash("sha256").update(markdown).digest("hex"));
			await writeFile(path, new Uint8Array(maxBytes + 1));
			assert.match((await loadReport(files, path, ctx, origin)).error ?? "", /8 MiB/);
			assert.equal(snapshot.source.slice(start, start + 8), "Baseline");
		},
		context,
		{ principal: { ...by, signIn } },
	);
});
