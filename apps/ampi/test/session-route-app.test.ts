import "./bound.ts";
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import type { Page, WebSocketRoute } from "playwright";
import { app, componentPage } from "./component-page.ts";
import { ENGINE_NAMES, engineSkip, type EngineName } from "./engines.ts";

// One Session has one route, `#/h/<Host ID>/t/<thread>`. The real App, built in memory from web/src, runs against a hub
// that is a script on the page's WebSocket. The hub lists its Hosts only after the App's first render, like a hub that
// answers late. A Session view mounts only under a listed Pi Host, so no frame in any case names the bare Host ID. A
// durable thread (an old link or pin) has no source on main: it stays unresolved and says the durable line is frozen, naming its last release.

const ORIGIN = "http://localhost";
const PI = { id: "devbox", link: "devbox#pi", label: "devbox", kind: "pi-local", status: "connected" };
const THREAD = "pi:sess-a";
const ROUTE = `#/h/devbox/t/${encodeURIComponent(THREAD)}`;
const DURABLE_THREAD = "c1";
const view = { conversationId: THREAD, hiddenBefore: false, entries: [{ id: "e0", kind: "user", text: "Hello", images: 0 }], live: {}, inbox: {}, agent: { cwd: "/work" }, usage: { costUsd: 0 } };
const thread = { id: THREAD, title: "One route", createdAt: 0, updatedAt: 0, kind: "thread", activity: "idle", queued: 0, costUsd: 0 };

const APP = app();

type Host = typeof PI & Record<string, unknown>;
type Frame = { t: string; id?: number; host?: string; op?: string; args?: { threadId?: string; pinned?: boolean; host?: string }; topic?: { kind?: string } };
type Hub = { page: Page; frames: Frame[]; list(hosts: Host[]): void };
type HostsExtra = { skipped?: { id: string; label: string; kind: string }[]; pins?: { host: string; threadId: string; title: string }[] };
/**
 * `hosts`: the first Host list, 300 ms after the socket opens, or none. `extra`: the hosts frame's skipped rows and the
 * hub's pins. `refuse`: the hub closes every socket.
 */
async function open(t: TestContext, engine: EngineName, opts: { storage?: Record<string, string>; hosts?: Host[] | null; extra?: HostsExtra; refuse?: true } = {}): Promise<Hub> {
	const frames: Frame[] = [];
	t.after(() => {
		assert.deepEqual(errors, [], "no page error");
		assert.deepEqual(frames.filter((f) => f.host === PI.id), [], "no frame names the bare Host ID");
	});
	const sends: ((frame: unknown) => void)[] = [];
	// The hub's pin list, changed by pins.set as src/hub/hub.ts does: every window gets the new list, then the caller its reply.
	let pins = opts.extra?.pins ?? [];
	const hub = (client: WebSocketRoute) => {
		if (opts.refuse) return client.close();
		const send = (frame: unknown) => client.send(JSON.stringify(frame));
		sends.push(send);
		const hosts = opts.hosts === undefined ? [PI] : opts.hosts;
		if (hosts) setTimeout(() => {
			send({ t: "hosts", hosts, ...(opts.extra?.skipped ? { skipped: opts.extra.skipped } : {}) });
			if (opts.extra?.pins) send({ t: "pins", pins });
		}, 300);
		client.onMessage((message) => {
			const frame = JSON.parse(String(message));
			frames.push(frame);
			if (frame.t === "hub" && frame.op === "pins.set" && frame.args?.pinned === false) {
				pins = pins.filter((pin) => pin.threadId !== frame.args!.threadId);
				for (const each of sends) each({ t: "pins", pins });
				send({ t: "res", id: frame.id, ok: true, value: {} });
			} else if (frame.t === "sub") send({ t: "snap", sid: frame.sid, value: frame.topic?.kind === "thread" ? view : frame.topic?.kind === "threads" ? { backend: "pi", threads: { [THREAD]: thread } } : {} });
			else if (frame.t === "req" || frame.t === "hub") send({ t: "res", id: frame.id, ok: false, error: { code: "unsupported", message: "not in this test" } });
		});
	};
	const { page, errors } = await componentPage(t, { engine, serve: APP, timeout: 10_000, navigation: 10_000, origin: ORIGIN, path: null, context: { viewport: { width: 1400, height: 800 } }, hub,
		init: (page) => page.addInitScript((storage) => { if (!sessionStorage.getItem("seeded")) { for (const [k, v] of Object.entries(storage)) localStorage.setItem(k, v); sessionStorage.setItem("seeded", "1"); } }, opts.storage ?? {}) });
	return { page, frames, list: (hosts) => { for (const send of sends) send({ t: "hosts", hosts }); } };
}

const composer = (page: Page) => page.getByRole("textbox", { name: "Message the agent" });
const unresolved = (page: Page) => page.locator("[data-session-unresolved]");

for (const engine of ENGINE_NAMES) {
	test(`session route app (${engine}): a durable thread route and a durable link-key cite stay unresolved, say the durable line is frozen and name its last release, and subscribe nothing`, { skip: engineSkip(engine) }, async (t) => {
		const { page, frames } = await open(t, engine);
		await page.goto(`${ORIGIN}/#/v/overview`);
		await page.waitForTimeout(500);
		// A cite stored in Arc or Rarebit text by the durable link key.
		await page.evaluate((thread) => {
			const a = document.createElement("a");
			a.href = `#/h/devbox%23durable/t/${thread}?e=e0`;
			a.textContent = "[#e0]";
			a.id = "old-cite";
			document.body.append(a);
		}, DURABLE_THREAD);
		await page.locator("#old-cite").click();
		await unresolved(page).filter({ hasText: "This thread belongs to the durable node." }).waitFor();
		assert.match(await unresolved(page).textContent() ?? "", /release\/durable/);
		assert.equal(await page.evaluate(() => location.hash), `#/h/devbox%23durable/t/${DURABLE_THREAD}?e=e0`, "the cite stays as typed");
		assert.equal(await composer(page).count(), 0, "no Session view mounts");
		assert.deepEqual(frames.filter((f) => f.t === "sub" && f.topic?.kind === "thread"), [], "no thread subscribed");
	});

	test(`session route app (${engine}): skipped hub.json rows show one hint, and a durable pin renders unresolved`, { skip: engineSkip(engine) }, async (t) => {
		const skipped = [{ id: "mac", label: "mac", kind: "local" }, { id: "far", label: "far", kind: "ssh" }];
		const { page, frames } = await open(t, engine, { extra: { skipped, pins: [{ host: "mac#durable", threadId: DURABLE_THREAD, title: "Old durable work" }] } });
		await page.goto(`${ORIGIN}/#/v/overview`);
		await page.locator(`.side-section[data-host="${PI.id}"]`).waitFor();
		const hint = page.locator("[data-skipped-hosts]");
		await hint.waitFor();
		assert.equal(await page.getByText("release/durable", { exact: false }).count(), 1, "the window names the last durable release once");
		assert.equal(await hint.getAttribute("data-skipped-hosts"), "mac far");
		assert.match(await hint.textContent() ?? "", /Not shown: mac, far\./);
		const pin = page.locator(`.pin-row[data-pin="${DURABLE_THREAD}"]`);
		await pin.and(page.locator(".gone")).waitFor();
		assert.equal(await pin.locator("a[href]").count(), 0, "the durable pin opens nothing");
		assert.ok(frames.every((f) => f.host === undefined || f.host === PI.link), `every frame names the Pi Host: ${JSON.stringify(frames.map((f) => f.host))}`);
	});

	test(`session route app (${engine}): an unresolved pinned Session offers Find with its title and Unpin, in its view and its sidebar row; Find opens the Sessions scope`, { skip: engineSkip(engine) }, async (t) => {
		const pin = { host: "mac#durable", threadId: DURABLE_THREAD, title: "Old durable work" };
		const { page, frames } = await open(t, engine, { extra: { pins: [pin] } });
		await page.goto(`${ORIGIN}/#/h/mac%23durable/t/${DURABLE_THREAD}`);
		const view = unresolved(page).filter({ hasText: "This thread belongs to the durable node." });
		await view.waitFor();
		const search = page.getByRole("textbox", { name: "Find a Session" });
		const scope = page.getByRole("group", { name: "Search scope" }).locator('[aria-pressed="true"]');
		// The palette's last scope was Prose: a Find still searches Session names.
		await page.keyboard.press("ControlOrMeta+k");
		await search.waitFor();
		await search.press("Tab");
		assert.equal(await scope.textContent(), "Prose");
		await page.keyboard.press("Escape");
		await search.waitFor({ state: "detached" });
		await view.getByRole("button", { name: "Find “Old durable work”" }).click();
		await search.waitFor();
		assert.equal(await search.inputValue(), "Old durable work", "Find searches the pin's saved title");
		assert.equal(await scope.textContent(), "Sessions", "Find opens the Sessions scope");
		await page.keyboard.press("Escape");
		await search.waitFor({ state: "detached" });
		const row = page.locator(`.pin-row[data-pin="${DURABLE_THREAD}"]`);
		await row.and(page.locator(".gone")).waitFor();
		// A gone row links nowhere, so its Find and × show without hover or focus, and the row's keys reach Find.
		await page.mouse.move(1000, 700);
		const find = row.getByRole("button", { name: "Find Old durable work" });
		assert.ok(await find.isVisible(), "the gone row's Find shows without hover");
		assert.ok(await row.getByRole("button", { name: "Unpin Old durable work" }).isVisible(), "the gone row's × shows without hover");
		await page.locator('[data-nav-page="overview"]').focus();
		const onRow = () => row.locator("a.title").evaluate((a) => document.activeElement === a);
		for (let step = 0; step < 10 && !(await onRow()); step++) await page.keyboard.press("j");
		assert.ok(await onRow(), "j reaches the gone row from the Overview row");
		await page.keyboard.press("Enter");
		await search.waitFor();
		assert.equal(await search.inputValue(), "Old durable work", "the gone row's Find searches the same title");
		assert.equal(await scope.textContent(), "Sessions");
		await page.keyboard.press("Escape");
		await search.waitFor({ state: "detached" });
		await view.getByRole("button", { name: "Unpin" }).click();
		await row.waitFor({ state: "detached" });
		assert.deepEqual(frames.filter((f) => f.op === "pins.set").map((f) => f.args), [{ host: pin.host, threadId: DURABLE_THREAD, pinned: false }], "Unpin sends one pins.set for this pin");
		await view.getByRole("button", { name: "Unpin" }).waitFor({ state: "detached" });
		// After Unpin the view still finds the Session, by its ID.
		await view.getByRole("button", { name: `Find “${DURABLE_THREAD}”` }).click();
		await search.waitFor();
		assert.equal(await search.inputValue(), DURABLE_THREAD, "after Unpin, Find searches the thread ID");
	});

	test(`session route app (${engine}): a gone pin without a title finds by its ID, in its sidebar row and its view`, { skip: engineSkip(engine) }, async (t) => {
		const { page } = await open(t, engine, { extra: { pins: [{ host: "mac#durable", threadId: DURABLE_THREAD, title: "" }] } });
		await page.goto(`${ORIGIN}/#/h/mac%23durable/t/${DURABLE_THREAD}`);
		const search = page.getByRole("textbox", { name: "Find a Session" });
		const row = page.locator(`.pin-row[data-pin="${DURABLE_THREAD}"]`);
		await row.and(page.locator(".gone")).waitFor();
		await row.getByRole("button", { name: `Find ${DURABLE_THREAD}` }).click();
		await search.waitFor();
		assert.equal(await search.inputValue(), DURABLE_THREAD, "the row's Find searches the pin's ID");
		await page.keyboard.press("Escape");
		await search.waitFor({ state: "detached" });
		await unresolved(page).getByRole("button", { name: `Find “${DURABLE_THREAD}”` }).click();
		await search.waitFor();
		assert.equal(await search.inputValue(), DURABLE_THREAD, "the view's Find searches the pin's ID");
	});

	test(`session route app (${engine}): when the hub drops the Session's Host, its views unmount and say why`, { skip: engineSkip(engine) }, async (t) => {
		const { page, list } = await open(t, engine);
		await page.goto(`${ORIGIN}/${ROUTE}`);
		await composer(page).waitFor();
		list([]);
		await unresolved(page).filter({ hasText: "This Host is not listed: devbox." }).waitFor();
		assert.equal(await composer(page).count(), 0, "the Session's view unmounted");
	});

	test(`session route app (${engine}): a link blip keeps the Session's view mounted and its draft`, { skip: engineSkip(engine) }, async (t) => {
		const { page, list } = await open(t, engine);
		await page.goto(`${ORIGIN}/${ROUTE}`);
		await composer(page).fill("half a thought");
		const mounted = await composer(page).elementHandle();
		// The hosts frame lists every link in every status, so resolution holds through the blip.
		list([{ ...PI, status: "disconnected", since: 0, error: "connection reset", hint: "retrying" }]);
		await page.waitForTimeout(300);
		list([{ ...PI, status: "connecting", phase: "transport", since: 0, hint: "connecting" }]);
		await page.waitForTimeout(300);
		list([PI]);
		await page.waitForTimeout(300);
		assert.equal(await unresolved(page).count(), 0, "the route stayed resolved");
		assert.equal(await mounted!.evaluate((el) => el.isConnected), true, "the composer was not unmounted and remounted");
		assert.equal(await composer(page).inputValue(), "half a thought", "the draft is kept");
	});

	test(`session route app (${engine}): a Pi thread on a Host the hub has not listed waits for it`, { skip: engineSkip(engine) }, async (t) => {
		const { page, frames, list } = await open(t, engine, { hosts: [] });
		await page.goto(`${ORIGIN}/${ROUTE}`);
		await unresolved(page).filter({ hasText: "This Host is not listed: devbox." }).waitFor();
		assert.equal(await composer(page).count(), 0, "no Session view without its Host");
		assert.deepEqual(frames.filter((f) => f.t === "sub" && f.topic?.kind === "thread"), [], "no thread subscribed");
		list([PI]);
		await composer(page).waitFor();
		const threadSubs = frames.filter((f) => f.t === "sub" && f.topic?.kind === "thread").map((f) => f.host);
		assert.deepEqual(threadSubs, [PI.link], "the thread subscribed once, to the Pi source");
	});

	test(`session route app (${engine}): a hub that never lists its Hosts shows a quiet view, then a wait, then a cause and a reload`, { skip: engineSkip(engine) }, async (t) => {
		const { page } = await open(t, engine, { hosts: null });
		// An installed clock runs at real speed until it is paused. Paused before the page loads, the view's 300 ms and 5 s
		// marks pass only through runFor, so a slow machine cannot reach them early.
		await page.clock.install({ time: 0 });
		await page.clock.pauseAt(1000);
		await page.goto(`${ORIGIN}/${ROUTE}`);
		await unresolved(page).waitFor({ state: "attached" });
		assert.equal(await unresolved(page).textContent(), "", "a fast boot shows no message");
		await page.clock.runFor(400);
		await unresolved(page).filter({ hasText: "Connecting to the hub…" }).waitFor();
		await page.clock.runFor(5000);
		await unresolved(page).filter({ hasText: "The hub has not listed its Hosts." }).waitFor();
		await unresolved(page).getByRole("button", { name: "Reload" }).waitFor();
	});

	test(`session route app (${engine}): with no hub connection, a Session route says so with the Sidebar's words`, { skip: engineSkip(engine) }, async (t) => {
		const { page } = await open(t, engine, { refuse: true });
		await page.goto(`${ORIGIN}/${ROUTE}`);
		const note = unresolved(page).filter({ hasText: "Not connected to the hub." });
		await note.waitFor();
		assert.equal(await note.textContent(), await page.locator("[data-hub-disconnected]").textContent());
	});

	test(`session route app (${engine}): a route with a malformed escape renders the Overview`, { skip: engineSkip(engine) }, async (t) => {
		const { page } = await open(t, engine);
		await page.goto(`${ORIGIN}/#/h/devbox/t/%E0%A4`);
		await page.locator(".main-slot .topbar b", { hasText: "Overview" }).waitFor();
		assert.equal(await page.evaluate(() => location.hash), "#/h/devbox/t/%E0%A4", "the address stays as typed");
	});
}
