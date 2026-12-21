import "./bound.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { PAGE_LOAD_MS } from "./page-load.ts";
import { component, componentPage, src } from "./component-page.ts";
import { ENGINE_NAMES, engineSkip } from "./engines.ts";

// The real row menu beside two scroll regions; no Host connection or owner data.
const PIN_MENU = component("pin-menu", `
	import React from 'react'; import {createRoot} from 'react-dom/client';
	import {PinMenu, openPinMenu} from ${src("components/Pinned.tsx")};
	const h = React.createElement, tall = h('div', {style: {height: '2000px'}});
	createRoot(document.getElementById('root')).render(h(React.Fragment, null,
		h('div', {id: 'side', style: {height: '200px', overflow: 'auto'}}, h('div', {className: 'row', onContextMenu: (e) => openPinMenu(e, 'demo', 't1', 'One')}, 'One'), tall),
		h('div', {id: 'page', style: {height: '200px', overflow: 'auto'}}, tall),
		h(PinMenu)));
`);

for (const engine of ENGINE_NAMES) test(`pin menu (${engine}): a scroll in another region keeps it open; a scroll that moves its row closes it`, { skip: engineSkip(engine) }, async (t) => {
	const { page } = await componentPage(t, { engine, serve: PIN_MENU, timeout: 2000 });
const menu = page.locator(".row-menu");
await page.locator(".row").click({ button: "right", timeout: PAGE_LOAD_MS });
await menu.waitFor();
// The Overview page scrolls itself as Sessions arrive; the sidebar row stays put.
await page.evaluate(() => { document.getElementById("page")!.scrollTop = 300; });
await page.waitForTimeout(100);
assert.equal(await menu.count(), 1, "a scroll in another region closed the menu");
assert.equal(await menu.locator("button").innerText(), "Pin to top");
await page.evaluate(() => { document.getElementById("side")!.scrollTop = 300; });
await menu.waitFor({ state: "detached" });
});
