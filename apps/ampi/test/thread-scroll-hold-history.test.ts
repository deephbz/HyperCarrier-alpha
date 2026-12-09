import "./bound.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { engineSkip } from "./engines.ts";
import { END_BAND } from "../web/src/keep-place.ts";
import { anchor, ENGINES, entries, frames, gap, newButton, open, screenOf, scrollAway, settled, view } from "./thread-scroll-fixture.ts";

// Scroll hold (see thread-scroll-hold.test.ts) while an earlier page is read: the page lands above a reader who moved
// while it was held, and the history cue or error box above the transcript comes and goes. The reader's entry keeps its
// screen line, and a reader back at the end keeps the live tail painted.

for (const engine of ENGINES) test(`scroll hold (${engine}): settled upward flick keeps its anchor through history and source`, { skip: engineSkip(engine) }, async (t) => {
	const { page, send, answer } = await open(t, 300, "pi", engine);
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
	assert.ok(await gap(page) <= 2, "the reader starts at the tail");
	await page.getByRole("button", { name: "Read an earlier page" }).click();
	await historyRequested;
	await page.locator('[data-region="transcript"]').hover();
	await page.mouse.wheel(0, -500);
	await settled(page);
	assert.ok(await gap(page) > END_BAND, "the upward flick settles away from the tail");
	const read = await anchor(page);
	releaseHistory!();
	await page.locator('[data-entry="history-99"]').waitFor({ state: "attached" });
	send({ ...view(303, "", 3), hiddenBefore: true, sourceVersion: "v303" });
	await newButton(page).getByText("↓ 3 new messages", { exact: true }).waitFor();
	// The history cue can show above the transcript before or after the read and leaves when the page lands: the screen
	// line holds, not the offset from the transcript's top.
	const screen = await screenOf(page, read.id);
	assert.ok(screen !== null && Math.abs(screen - read.screen) <= 2, `the settled away anchor survives history and source: ${read.screen} to ${screen}`);
	assert.ok(await gap(page) > END_BAND, "the reader remains away after both updates");
	assert.equal(await newButton(page).textContent(), "↓ 3 new messages", "the away reader sees the exact count");
});

// Chrome above the transcript (the history cue, ThreadView CUE_DELAY 300 ms; the history error box) moves it on screen.
// The cue shows while a read is held and leaves when the page lands; an error box replaces it when the read fails, and
// Retry removes the box. Whatever comes first, the chrome or the read, the read entry keeps its screen line through the
// landing (keep-place.ts Anchor, one-gui-views.md "Keep the reading place"). "no cue" is the control without chrome.
for (const engine of ENGINES) for (const order of ["cue before the read", "cue after the read", "no cue", "error box, then Retry"] as const) test(`scroll hold (${engine}): an earlier page that lands while chrome above moves keeps the read entry's screen line, ${order}`, { skip: engineSkip(engine) }, async (t) => {
	const { page, send, answer } = await open(t, 300, "pi", engine);
	let releaseHistory: ((ok: boolean) => void) | undefined;
	let reads = 0;
	let markRequested!: () => void;
	const historyRequested = new Promise<void>((resolve) => { markRequested = resolve; });
	const page100 = (version: unknown) => ({ ok: true as const, value: { entries: entries(100).map((entry, i) => ({ ...entry, id: `history-${i}` })), more: true, version: String(version) } });
	answer((frame, reply) => {
		if (frame.op !== "thread.history") return false;
		// The Retry read lands at once.
		if (++reads > 1) { reply(page100(frame.args.version)); return true; }
		markRequested();
		releaseHistory = (ok) => reply(ok ? page100(frame.args.version) : { ok: false as const, error: { code: "host_disconnected", message: "Synthetic history failure" } });
		return true;
	});
	send({ ...view(300), hiddenBefore: true, sourceVersion: "v300" });
	await frames(page);
	// Hold the cue's timer: the first 300 ms timer after the click is the cue's (FindBar's 300 ms settle runs only while
	// Find is open, and this view never opens it). The test fires it at a chosen point and checks the cue's state at the read.
	await page.evaluate(() => {
		const w = window as any, real = w.setTimeout;
		w.cue = undefined;
		w.setTimeout = (fn: () => void, ms?: number, ...rest: unknown[]) => {
			if (ms !== 300) return real(fn, ms, ...rest);
			w.setTimeout = real;
			w.cue = fn;
			return real(() => {}, 1e9);
		};
	});
	const showCue = async () => {
		assert.ok(await page.evaluate(() => { const w = window as any, fn = w.cue; w.cue = undefined; fn?.(); return Boolean(fn); }), "the cue's timer was held");
		await page.locator("[data-history-cue]").waitFor();
		await settled(page);
	};
	const transcriptTop = () => page.locator('[data-region="transcript"]').evaluate((el: HTMLElement) => el.getBoundingClientRect().top);
	const holds = async (read: { id: string; screen: number }, when: string) => {
		const screen = await screenOf(page, read.id);
		assert.ok(screen !== null && Math.abs(screen - read.screen) <= 1, `${when} keeps ${read.id} at its screen line: ${read.screen} to ${screen}`);
	};
	await page.getByRole("button", { name: "Read an earlier page" }).click();
	await historyRequested;
	await page.locator('[data-region="transcript"]').hover();
	await page.mouse.wheel(0, -500);
	await settled(page);
	assert.ok(await gap(page) > END_BAND, "the reader is away from the tail");
	if (order === "cue before the read") await showCue();
	const read = await anchor(page);
	assert.equal(await page.locator("[data-history-cue]").count(), order === "cue before the read" ? 1 : 0, `the cue's state at the read: ${order}`);
	if (order === "cue after the read") {
		await showCue();
		await holds(read, "the cue");
	}
	const before = await transcriptTop();
	if (order === "error box, then Retry") {
		releaseHistory!(false);
		const box = page.locator(".err-box", { hasText: "Synthetic history failure" });
		await box.waitFor();
		await settled(page);
		assert.ok(await transcriptTop() - before > 10, "the error box moves the transcript down on screen");
		await holds(read, "the error box");
		await box.getByRole("button", { name: "Retry" }).click();
	} else releaseHistory!(true);
	await page.locator('[data-entry="history-99"]').waitFor({ state: "attached" });
	await settled(page);
	assert.equal(await page.locator(".entry-missing, .err-box").count(), 0, "no chrome stays above the transcript");
	const after = await transcriptTop();
	if (order === "no cue" || order === "error box, then Retry") assert.ok(Math.abs(after - before) <= 1, `the transcript ends where it was read: ${before} to ${after}`);
	else assert.ok(before - after > 10, `the transcript moves up on screen as the cue leaves: ${before} to ${after}`);
	await holds(read, "the landed page");
});

for (const engine of ENGINES) test(`scroll hold (${engine}): input before its first pixel leaves the reader away`, { skip: engineSkip(engine) }, async (t) => {
	const { page, send, answer } = await open(t, 300, "pi", engine);
	answer((frame, reply) => {
		if (frame.op !== "thread.history") return false;
		reply({ ok: true, value: { entries: entries(100).map((entry, i) => ({ ...entry, id: `history-${i}` })), more: true, version: String(frame.args.version) } });
		return true;
	});
	send({ ...view(300), hiddenBefore: true, sourceVersion: "v300" });
	assert.ok(await gap(page) <= 2, "the reader starts at the tail");
	await page.getByRole("button", { name: "Read an earlier page" }).click();
	await page.locator('[data-entry="history-99"]').waitFor({ state: "attached" });
	await page.locator('[data-region="transcript"]').hover();
	await page.mouse.wheel(0, -500);
	send({ ...view(303, "", 3), hiddenBefore: true, sourceVersion: "v303" });
	await settled(page);
	assert.ok(await gap(page) > END_BAND, "the reader stays away after the input and render race");
	await newButton(page).getByText("↓ 3 new messages", { exact: true }).waitFor();
	assert.equal(await newButton(page).textContent(), "↓ 3 new messages", "the away reader sees the exact count");
});

for (const engine of ENGINES) test(`scroll hold (${engine}): returning after an older page keeps the live tail painted`, { skip: engineSkip(engine) }, async (t) => {
	const { page, send, answer } = await open(t, 300, "pi", engine);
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
	assert.ok(await gap(page) > 1000, "the reader moved away while the older-page request is held");
	await page.locator('[data-region="transcript"]').evaluate((el: HTMLElement) => { el.scrollTop = el.scrollHeight; });
	await frames(page);
	assert.ok(await gap(page) <= 2, "the reader returned to the end before the history reply");
	releaseHistory!();
	await page.locator('[data-entry="history-99"]').waitFor({ state: "attached" });

	const next = (n: number) => ({ ...view(n, "", Math.max(0, n - 300)), hiddenBefore: true, sourceVersion: `v${n}` });
	send(next(399));
	await page.locator('[data-entry="e398"]').waitFor({ state: "attached" });
	await frames(page);
	const painted = await page.locator('[data-region="transcript"] [data-entry^="e3"]').count();
	assert.equal(painted, 99, "all newest source entries e300-e398 are painted");
	assert.ok(await gap(page) <= 2, `the reader stays at the end; gap ${await gap(page)}`);
	assert.equal(await newButton(page).count(), 0, "a reader at the end sees no new-entry pill");
});
