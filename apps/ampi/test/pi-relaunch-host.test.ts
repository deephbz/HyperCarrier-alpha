import "./bound.ts";
// The hub's thread.relaunch (pi-backend.md section 5) end to end: browser, hub, PiHost, a real remote agent, the fake
// carrier and a real fake Pi process. Purpose: the fast-lane proof that the real processes and the hub compose; the
// agent's relaunch cases run simulated in pi-relaunch-sim.test.ts and on real processes in pi-relaunch.test.ts.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { test } from "node:test";
import { piStart } from "./pi-fixtures.ts";
import { setup, whenFiles } from "./pi-host-fixtures.ts";
import { installPi, PANE } from "./pi-relaunch-scenarios.ts";
import { realWorld } from "./pi-relaunch-real.ts";
import { PiHost } from "../src/pi/host.ts";

test("pi host: thread.relaunch checks, relaunches, and marks the queue it stopped", async (t) => {
	const { f, hub, browser } = await setup(t, { agent: { relaunchStopMs: 3000, relaunchControlMs: 3000, shellReadyMs: 1000 } });
	const host = [...hub.links.values()].find((l) => l instanceof PiHost)!;
	const pi = installPi(t, realWorld(t), f, { pi: { idle: false, queue: true } });
	await pi.pi();
	const threads = browser.sub("devbox", { kind: "threads" });
	await browser.until<any>(threads, (v) => v.threads["pi:sess-b"]?.control === true);
	const thread = browser.sub("devbox", { kind: "thread", threadId: "pi:sess-b" });
	// The Host relaunches only a Session it holds a copy of: its file names the Session for the new Pi.
	await browser.until<any>(thread, (v) => v?.entries?.length > 0);
	const sent: any = await browser.req("devbox", "thread.submit", { threadId: "pi:sess-b", content: "queued for later", whenBusy: "followUp" });
	assert.equal(sent.submission, "sub-1");
	const refusal = (args: unknown) => browser.req("devbox", "thread.relaunch", args).then(() => ({ code: "answered" }), (e: { code?: string; message: string }) => ({ code: e.code, message: e.message }));
	assert.deepEqual(await refusal({ threadId: "pi:sess-b", requestId: "nope" }), { code: "invalid", message: "requestId must be a UUID" });
	assert.deepEqual(await refusal({ threadId: "pi:sess-nope", requestId: randomUUID() }), { code: "not_found", message: "Unknown Session on this Host" });
	assert.deepEqual(await browser.req("devbox", "thread.relaunch", { threadId: "pi:sess-b", requestId: randomUUID(), check: true }),
		{ evidence: "checked", check: { activity: "working", queued: 1, editorEmpty: true, dropped: [], control: true } });
	assert.equal((await refusal({ threadId: "pi:sess-b", requestId: randomUUID() })).code, "busy");

	const run = browser.req("devbox", "thread.relaunch", { threadId: "pi:sess-b", requestId: randomUUID(), force: true });
	await browser.until<any>(threads, (v) => v.threads["pi:sess-b"]?.relaunching === true);
	const done: any = await run;
	assert.equal(done.evidence, "started");
	assert.equal(done.startedBy, "carrier");
	assert.equal(done.pane, PANE);
	assert.deepEqual([done.returned, done.delivered], [["sub-1"], []]);
	await browser.until<any>(threads, (v) => v.threads["pi:sess-b"] && !v.threads["pi:sess-b"].relaunching);
	// The new Pi's control lists no old submission: after more discovery passes, the item stays `stopped` with its text.
	// Each pass writes the fake carrier's lists.log under f.dir, which wakes the wait.
	await whenFiles(f.dir, () => host.agentsFrames, "an agents frame");
	const to = host.agentsFrames + 3;
	await whenFiles(f.dir, () => host.agentsFrames >= to, "three more agents frames");
	const view = await browser.until<any>(thread, (v) => v?.inbox?.items?.some((i: any) => i.id === "sub-1" && i.state === "stopped"));
	assert.equal(view.inbox.items.find((i: any) => i.id === "sub-1").content, "queued for later");

	// A refused start reaches the browser with its raw cause and the command the owner can type instead.
	const s = f.state;
	s.runLineError = "refused";
	f.setState(s);
	const refused: any = await browser.req("devbox", "thread.relaunch", { threadId: "pi:sess-b", requestId: randomUUID(), force: true }).then(() => ({}), (e) => e);
	assert.equal(refused.code, "start_refused");
	assert.equal(refused.detail, "carrier_refused: refused: fake runLine error");
	assert.equal(refused.command, piStart(f, `--session ${resolve(f.sessionB)}`));
});
