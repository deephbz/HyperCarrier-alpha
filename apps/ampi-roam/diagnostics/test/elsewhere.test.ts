// Another session's diagnostics, on a real server whose sessions run in their own workers. Detects: a session that an
// agent cannot diagnose from outside, one it may not reach but can, and a call that no agent made.
import assert from "node:assert/strict";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as ctx, sessionOf, withAbortSignal } from "@earendil-works/pi-roam/v1";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { ids, owner, ROOT_CONVERSATION, TEST_MODEL_PROVIDER, testModelProvider, testServer, thingsStore } from "@earendil-works/pi-roam/v1/testing";
import { ReachAgent } from "../../reach/contract.ts";

test("an agent reads the diagnostics of another session that it may reach", { timeout: 110_000 }, async (t) => {
	const server = await testServer({ plugins: [import.meta.dirname + "/../..", TEST_MODEL_PROVIDER] }, ctx);
	t.after(() => server.close(ctx));
	const by = await owner(server, ctx);
	const { pi: workspace } = await thingsStore(server.host, ctx);
	const provider = await testModelProvider(server, { workspace, by }, ctx);
	const as = <T>(principal: any, work: (root: any) => Promise<T>) => server.host.root(work, withAbortSignal(AbortSignal.timeout(45_000), ctx), { principal });
	const make = (name: string) => as(by, async (root) => sessionOf((await makeWorkspace(await root.get(Things, {}), SessionWorkspace, {
		workspace, name, by: { kind: "person", person: by.person }, input: { model: { provider, model: ids.model("faux-1"), thinking: "off" } },
	}, root)).workspace));
	const [asker, other] = [await make("Asker"), await make("Other")];
	const read = (input: object, principal: object = { kind: "worker", session: asker }) =>
		as(principal, async (root) => (await root.get(ReachAgent, {})).diagnose({ input, caller: ROOT_CONVERSATION }, root)) as Promise<any>;
	const report = await read({ session: other });
	assert.equal(report.status, "ok", JSON.stringify(report));
	assert.equal(report.compaction.verdict.state, "unused");
	assert.equal(report.compaction.now.model, "faux-1");
	assert.equal(report.team.verdict.state, "unused");
	assert.deepEqual(await read({ session: other, compaction: 1 }), { status: "ok", clipped: false });
	assert.equal((await read({ session: ids.session("missing") })).status, "refused");
	await assert.rejects(read({ session: other }, by), "only a session's worker may ask");
});
