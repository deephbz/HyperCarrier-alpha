import "./bound.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { engineSkip } from "./engines.ts";
import { END_BAND } from "../web/src/keep-place.ts";
import { anchor, ENGINES, entries, frames, gap, newButton, offsetOf, open, screenOf, scrollAway, settled, view } from "./thread-scroll-fixture.ts";

// Scroll hold (see thread-scroll-hold.test.ts) at the painted end of a frozen window: a reader away from the end whose
// window ends before the source tail moves to its painted end, by any input or by none, while an earlier page is held.
// The window extends below and holds the reader's place; an explicit newest-end action follows the source tail.

for (const engine of ENGINES) test(`scroll hold (${engine}): an unexplained move to the painted end extends below and holds place`, { skip: engineSkip(engine) }, async (t) => {
	const { page, send, answer } = await open(t, 300, "pi", engine);
	answer((frame, reply) => {
		if (frame.op !== "thread.history") return false;
		reply({ ok: true, value: { entries: entries(100).map((entry, i) => ({ ...entry, id: `history-${i}` })), more: true, version: String(frame.args.version) } });
		return true;
	});
	send({ ...view(300), hiddenBefore: true, sourceVersion: "v300" });
	await page.getByRole("button", { name: "Read an earlier page" }).click();
	await page.locator('[data-entry="history-99"]').waitFor({ state: "attached" });
	await scrollAway(page);
	await settled(page);
	assert.ok(await gap(page) > END_BAND, "the reader starts away with history loaded");
	const next = (n: number) => ({ ...view(n, "", n - 300), hiddenBefore: true, sourceVersion: `v${n}` });
	send(next(303));
	await newButton(page).getByText("↓ 3 new messages", { exact: true }).waitFor();
	assert.equal(await page.locator('[data-entry="e302"]').count(), 0, "the source tail is not yet painted");
	const read = await page.evaluate(() => {
		const el = document.querySelector<HTMLElement>('[data-region="transcript"]')!;
		(window as any).returnInputs = 0;
		for (const type of ["wheel", "keydown", "touchstart", "touchmove", "pointerdown"]) el.addEventListener(type, () => { (window as any).returnInputs++; });
		el.scrollTop = el.scrollHeight;
		const top = el.getBoundingClientRect().top;
		const node = [...el.querySelectorAll<HTMLElement>("[data-entry]")].find((entry) => entry.getBoundingClientRect().bottom > top + 40)!;
		return { id: node.dataset.entry!, offset: node.getBoundingClientRect().top - top };
	});
	await page.locator('[data-entry="e302"]').waitFor({ state: "attached" });
	await settled(page);
	assert.equal(await page.evaluate(() => (window as any).returnInputs), 0, "no input event explains the move");
	const offset = await offsetOf(page, read.id);
	assert.ok(offset !== null && Math.abs(offset - read.offset) <= 1, `the extension holds ${read.id} within 1px: ${read.offset} to ${offset}`);
	assert.ok(await gap(page) > 2, "extending below the old painted end does not move the reader to the newest end");
	assert.equal(await newButton(page).textContent(), "↓ 3 new messages", "the reader still sees the exact unread count");
	await page.locator('[data-region="transcript"]').focus();
	await page.keyboard.press("End");
	await settled(page);
	assert.ok(await gap(page) <= 1, "End explicitly goes to the newest end");
	assert.equal(await newButton(page).count(), 0, "End clears the unread count");
	send(next(306));
	await page.locator('[data-entry="e305"]').waitFor({ state: "attached" });
	await settled(page);
	assert.ok(await gap(page) <= 1, "later live entries render at the followed end");
	assert.equal(await newButton(page).count(), 0, "later arrivals keep the reader following");
});

/** The least thumb length of the transcript bar that the scrollbar drag case styles. */
const THUMB = 40;
for (const engine of ENGINES) for (const method of ["scrollTop", "wheel", "scrollbar drag", "End", "PageDown", "Space", "pill"] as const) test(`scroll hold (${engine}): ${method} at an older painted end extends or goes newest`, { skip: method === "scrollbar drag" && engine === "webkit" ? "WebKit on macOS uses overlay scrollbars with no hit-testable thumb; scrollTop covers shared EXTEND behavior, not native drag extend delivery" : engineSkip(engine) }, async (t) => {
	const { page, send, answer } = await open(t, 300, "pi", engine, 1, 1, undefined, false, method === "scrollbar drag");
	// The drag presses the bar's thumb at a place computed from scrollTop. Chromium ignores ::-webkit-scrollbar while
	// scrollbar-color or a non-auto scrollbar-width applies; its native bar then has arrow buttons and its own least thumb
	// length, and a press beside the thumb pages instead of dragging. This bar has no buttons and a 40 px least thumb.
	if (method === "scrollbar drag") await page.addStyleTag({ content: `[data-region="transcript"] { scrollbar-width: auto !important; scrollbar-color: auto !important; } [data-region="transcript"]::-webkit-scrollbar { display: block !important; width: 16px !important; } [data-region="transcript"]::-webkit-scrollbar-thumb { background: #777 !important; min-height: ${THUMB}px !important; }` });
	let releaseHistory: (() => void) | undefined;
	let markRequested!: () => void;
	const historyRequested = new Promise<void>((resolve) => { markRequested = resolve; });
	answer((frame, reply) => {
		if (frame.op !== "thread.history") return false;
		markRequested();
		releaseHistory = () => reply({ ok: true, value: { entries: entries(100).map((entry, i) => ({ ...entry, id: `history-${i}` })), more: true, version: String(frame.args.version) } });
		return true;
	});
	send({ ...view(300), hiddenBefore: true, sourceVersion: "v300" });
	await page.getByRole("button", { name: "Read an earlier page" }).click();
	await historyRequested;
	// The held read shows its cue after a delay, and the cue makes the transcript shorter. The reader moves after it, so
	// the place and the scrollbar keep their geometry until the release.
	await page.locator("[data-history-cue]").waitFor();
	await scrollAway(page);
	// The drag starts near the window's top: the thumb sits next to the track's top, where an estimate errs most.
	if (method === "scrollbar drag") await page.locator('[data-region="transcript"]').evaluate((el: HTMLElement) => { el.scrollTop = 1000; });
	await settled(page);
	assert.ok(await gap(page) > 1000, "the reader moved away while the older-page request is held");

	const next = (n: number) => ({ ...view(n, "", Math.max(0, n - 300)), hiddenBefore: true, sourceVersion: `v${n}` });
	send(next(399));
	await newButton(page).getByText("↓ 99 new messages", { exact: true }).waitFor();
	await frames(page);
	if (method === "scrollTop") await page.locator('[data-region="transcript"]').evaluate((el: HTMLElement) => { el.scrollTop = el.scrollHeight; });
	else if (method === "wheel") {
		await page.locator('[data-region="transcript"]').hover();
		await page.mouse.wheel(0, 100_000);
	} else if (method === "scrollbar drag") {
		const points = await page.locator('[data-region="transcript"]').evaluate((el: HTMLElement, thumb) => {
			const rect = el.getBoundingClientRect();
			const maxScroll = el.scrollHeight - el.clientHeight;
			const metrics = { width: el.offsetWidth, clientWidth: el.clientWidth };
			const thumbHeight = Math.max(thumb, Math.round(el.clientHeight * el.clientHeight / el.scrollHeight));
			const maxThumbTop = el.clientHeight - thumbHeight;
			const thumbTop = rect.top + Math.round(maxThumbTop * (el.scrollTop / maxScroll));
			return { x: rect.right - 4, fromY: thumbTop + thumbHeight / 2, toY: rect.bottom - thumbHeight / 2, metrics };
		}, THUMB);
		if (points.metrics.width <= points.metrics.clientWidth) {
			t.skip(`Chromium headless exposes no hit-testable native scrollbar: ${JSON.stringify(points.metrics)}; scrollTop covers shared EXTEND behavior, not native drag extend delivery`);
			return;
		}
		await page.mouse.move(points.x, points.fromY);
		await page.mouse.down();
		await page.mouse.move(points.x, points.toY, { steps: 8 });
		await page.mouse.up();
		// A press beside the thumb pages up a screen; the drag reaches the painted end, and that scroll extends the window.
		await settled(page);
		assert.equal(await page.locator('[data-entry="e398"]').count(), 1, `the drag reached the painted end; gap ${await gap(page)}`);
	} else if (method === "pill") {
		await newButton(page).getByText("↓ 99 new messages", { exact: true }).click();
	} else {
		const scroller = page.locator('[data-region="transcript"]');
		if (method === "PageDown" || method === "Space") {
			await scroller.evaluate((el: HTMLElement) => { el.scrollTop = el.scrollHeight - el.clientHeight - 601; });
			await frames(page);
		}
		await scroller.focus();
		await page.keyboard.press(method);
		await settled(page);
	}
	await settled(page);
	const explicitNewest = method === "End" || method === "pill";
	const read = explicitNewest ? undefined : await anchor(page);
	releaseHistory!();
	await page.locator('[data-entry="history-99"]').waitFor({ state: "attached" });
	await page.locator('[data-entry="e398"]').waitFor({ state: "attached" });
	await frames(page);
	const painted = await page.locator('[data-region="transcript"] [data-entry^="e3"]').count();
	assert.equal(painted, 99, "all newest source entries e300-e398 are painted after the local extension");
	if (explicitNewest) {
		assert.ok(await gap(page) <= 1, `the explicit newest-end action follows the source tail; gap ${await gap(page)}`);
		assert.equal(await newButton(page).count(), 0, "the explicit newest-end action clears the new-entry pill");
	} else {
		assert.ok(read);
		// The read came with the history cue shown, and the cue leaves when the page lands: the screen line holds.
		const screen = await screenOf(page, read.id);
		assert.ok(screen !== null && Math.abs(screen - read.screen) <= 1, `EXTEND holds ${read.id} within 1px: ${read.screen} to ${screen}`);
		assert.ok(await gap(page) > 1, "EXTEND does not follow the source tail");
		assert.equal(await newButton(page).textContent(), "↓ 99 new messages", "the reader sees the exact new-entry count");
		await page.locator('[data-region="transcript"]').focus();
		await page.keyboard.press("End");
		await settled(page);
		assert.ok(await gap(page) <= 1, "End explicitly goes to the newest");
		assert.equal(await newButton(page).count(), 0, "End clears the new-entry pill");
	}
	send(next(402));
	await page.locator('[data-entry="e401"]').waitFor({ state: "attached" });
	await frames(page);
	assert.ok(await gap(page) <= 1, "the followed newest end stays pinned through later arrivals");
});



for (const engine of ENGINES) for (const movement of ["scrollTop", "touch"] as const) for (const control of [false, true] as const) test(`scroll hold (${engine}): ${control ? "no-upward control" : `upward ${movement}`} during extend gesture`, { skip: engineSkip(engine) }, async (t) => {
	const { page, answer, send } = await open(t, 300, "pi", engine);
	let releaseHistory: (() => void) | undefined;
	let markRequested!: () => void;
	const historyRequested = new Promise<void>((resolve) => { markRequested = resolve; });
	answer((frame, reply) => {
		if (frame.op !== "thread.history") return false;
		markRequested();
		releaseHistory = () => reply({ ok: true, value: { entries: entries(100).map((entry, i) => ({ ...entry, id: `history-${i}` })), more: true, version: String(frame.args.version) } });
		return true;
	});
	send({ ...view(300), hiddenBefore: true, sourceVersion: "v300" });
	await page.getByRole("button", { name: "Read an earlier page" }).click();
	await historyRequested;
	await scrollAway(page);
	assert.ok(await gap(page) > 1000, "the reader starts away from the newest end");
	const next = (n: number) => ({ ...view(n, "", n - 300), hiddenBefore: true, sourceVersion: `v${n}` });
	send(next(303));
	await newButton(page).getByText("↓ 3 new messages", { exact: true }).waitFor();
	const scroller = page.locator('[data-region="transcript"]');
	await scroller.evaluate((el: HTMLElement) => { el.scrollTop = el.scrollHeight; });
	await frames(page);
	if (!control) {
		if (movement === "touch") await scroller.dispatchEvent("touchmove");
		await scroller.evaluate((el: HTMLElement) => { el.scrollTop -= 700; });
		await settled(page);
		assert.ok(await gap(page) > 600, `the upward ${movement} movement lands away before history is released`);
	}
	const read = await anchor(page);
	releaseHistory!();
	await page.locator('[data-entry="history-99"]').waitFor({ state: "attached" });
	const deliveredAfterMove = 306 - 300;
	send(next(306));
	if (control) {
		await newButton(page).getByText("↓ 6 new messages", { exact: true }).waitFor();
		assert.ok(await gap(page) > 1, "painting the newest source rows above the reader does not follow");
		assert.equal(await newButton(page).textContent(), "↓ 6 new messages", "the unpinned reader keeps the exact count");
	} else {
		await newButton(page).getByText(`↓ ${deliveredAfterMove} new messages`, { exact: true }).waitFor();
		// A slow run shows the history cue before the read, and the cue leaves when the page lands: the screen line holds.
		const screen = await screenOf(page, read.id);
		assert.ok(screen !== null && Math.abs(screen - read.screen) <= 1, `the reader stays at the read line after upward ${movement}: ${read.screen} to ${screen}`);
		assert.ok(await gap(page) > 60, `the reader stays away from the tail; gap ${await gap(page)}`);
		assert.equal(await newButton(page).textContent(), `↓ ${deliveredAfterMove} new messages`, `the away reader sees the exact delivered count (${deliveredAfterMove})`);
	}
});
