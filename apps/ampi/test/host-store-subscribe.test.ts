import "./bound.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import type { WebSocketRoute } from "playwright";
import { PAGE_LOAD_MS } from "./page-load.ts";
import { component, componentPage, src } from "./component-page.ts";
import { ENGINE_NAMES, engineSkip } from "./engines.ts";

// The real browser host store (client.ts) under React: two consumers of useHosts and usePins, a fake hub on the
// page's WebSocket, and a counter around hub.subscribeHosts. No Host connection or owner data.
const STORE = component("host-store-subscribe", `
		import React from 'react'; import {createRoot} from 'react-dom/client';
		import {hub, useHosts, usePins} from ${src("client.ts")};
		const counts = window.counts = {add: 0, remove: 0};
		const subscribe = hub.subscribeHosts.bind(hub);
		hub.subscribeHosts = (listener) => { counts.add++; const off = subscribe(listener); return () => { counts.remove++; return off(); }; };
		const h = React.createElement;
		function Consumer({name}) {
			const {hosts, connected, listed} = useHosts(); const pins = usePins();
			return h('p', {id: name}, [connected, listed, hosts.map((x) => x.link).join(','), pins.map((p) => p.threadId).join(',')].join(' | '));
		}
		function App() {
			const [tick, setTick] = React.useState(0); window.rerender = () => setTick((t) => t + 1);
			return h('div', {'data-tick': tick}, h(Consumer, {name: 'a'}), h(Consumer, {name: 'b'}));
		}
		createRoot(document.getElementById('root')).render(h(App));
`);

for (const engine of ENGINE_NAMES) test(`host store (${engine}): hub frames reach every consumer, and unrelated rerenders keep each subscription`, { skip: engineSkip(engine) }, async (t) => {
	let socket: WebSocketRoute | undefined;
	const { page } = await componentPage(t, { engine, serve: STORE, timeout: 2000, styles: false, hub: (ws) => { socket = ws; } });
	const text = async () => [await page.locator("#a").textContent(), await page.locator("#b").textContent()];
	const both = async (line: string) => { await page.locator("#b", { hasText: line }).waitFor({ timeout: PAGE_LOAD_MS }); assert.deepEqual(await text(), [line, line]); };
	await both("true | false |  | ");
	// Two consumers, each with three host snapshots and one pin snapshot.
	const counts = () => page.evaluate(() => ({ ...(window as any).counts }));
	assert.deepEqual(await counts(), { add: 8, remove: 0 });
	socket!.send(JSON.stringify({ t: "hosts", hosts: [{ id: "devbox", label: "devbox", kind: "pi-local", status: "connected", attempts: 0 }] }));
	await both("true | true | devbox | ");
	for (let i = 1; i <= 20; i++) {
		await page.evaluate(() => (window as any).rerender());
		await page.locator(`[data-tick="${i}"]`).waitFor();
	}
	assert.deepEqual(await counts(), { add: 8, remove: 0 }, "an unrelated rerender re-subscribed");
	socket!.send(JSON.stringify({ t: "pins", pins: [{ host: "devbox", threadId: "pi:sess-a", title: "A" }] }));
	await both("true | true | devbox | pi:sess-a");
	assert.deepEqual(await counts(), { add: 8, remove: 0 });
});
