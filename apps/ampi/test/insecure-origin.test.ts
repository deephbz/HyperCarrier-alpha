import "./bound.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { app, componentPage } from "./component-page.ts";
import { ENGINE_NAMES, engineSkip } from "./engines.ts";

// A hub served over http from a LAN address gives the page an insecure context, where the browser has no
// secure-context APIs such as its UUID minter. The real App, built in memory from web/src with its own vite config,
// loads from a non-loopback http origin, renders a Session's Composer, and sends a message under a version 4 request
// key from web/src/ids.ts. The hub is a script on the page's WebSocket.

const ORIGIN = "http://ampi-lan.test";
const HOST = { id: "devbox", link: "devbox#pi", label: "devbox", kind: "pi-local", status: "connected" };
const THREAD = "pi:c1";
const V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const view = { conversationId: "c1", hiddenBefore: false, entries: [], live: {}, inbox: {}, agent: { cwd: "/work" }, usage: { costUsd: 0 } };
const thread = { id: THREAD, title: "Insecure origin", createdAt: 0, updatedAt: 0, kind: "thread", activity: "idle", queued: 0, costUsd: 0 };

const APP = app();

for (const engine of ENGINE_NAMES) {
	test(`insecure origin (${engine}): the App renders the Composer and sends under a v4 request key`, { skip: engineSkip(engine) }, async (t) => {
		const submits: { op: string; requestId?: string; content?: string }[] = [];
		const { page, errors } = await componentPage(t, { engine, serve: APP, timeout: 20_000, origin: ORIGIN, path: `/#/h/${HOST.id}/t/${THREAD}`, context: { viewport: { width: 1400, height: 800 } }, hub: (client) => {
			const send = (frame: unknown) => client.send(JSON.stringify(frame));
			send({ t: "hosts", hosts: [HOST] });
			client.onMessage((message) => {
				const frame = JSON.parse(String(message));
				if (frame.t === "sub") send({ t: "snap", sid: frame.sid, value: frame.topic?.kind === "thread" ? view : frame.topic?.kind === "threads" ? { threads: { [THREAD]: thread } } : {} });
				else if (frame.t === "req" && frame.args?.requestId) {
					submits.push({ op: frame.op, requestId: frame.args.requestId, content: frame.args.content });
					send({ t: "res", id: frame.id, ok: true, value: {} });
				} else if (frame.t === "req" || frame.t === "hub") send({ t: "res", id: frame.id, ok: false, error: { code: "unsupported", message: "not in this test" } });
			});
		} });
		assert.deepEqual(await page.evaluate(() => ({ secure: window.isSecureContext, uuid: typeof (crypto as { randomUUID?: unknown }).randomUUID })), { secure: false, uuid: "undefined" }, "the page runs in an insecure context");
		const input = page.getByRole("textbox", { name: "Message the agent" });
		// A missing secure-context API throws while rendering; report that error, not the wait's timeout.
		await input.waitFor().catch((e) => { assert.deepEqual(errors, [], "no page error"); throw e; });
		await input.fill("Hello from the LAN");
		await input.press("Enter");
		for (let i = 0; i < 50 && submits.length < 1; i++) await page.waitForTimeout(100);
		assert.equal(submits.length, 1, `one send went out: ${JSON.stringify(submits)}`);
		assert.match(submits[0]!.requestId!, V4);
		assert.deepEqual(errors, [], "no page error");
	});
}
