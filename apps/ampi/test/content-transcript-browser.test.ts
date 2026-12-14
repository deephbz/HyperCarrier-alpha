import "./bound.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { ENGINES, open } from "./resize-edges-fixture.ts";
import { engineSkip } from "./engines.ts";
import { PHONE_BREAKPOINT_PX } from "../web/src/phone-breakpoint.ts";

const WORST_ROUTE = "#/h/devbox/t/pi%3Asess-content-worst?e=content-worst-2";
const WIDE_ROUTE = "#/h/devbox/t/pi%3Asess-content-worst?e=content-worst-4";

for (const [engine, type, path] of ENGINES) {
	test(`transcript content ${engine}: wide code, large diff and CJK/RTL/emoji render without page overflow`, { skip: engineSkip(engine) }, async (t) => {
		const page = await open(t, engine, type, path(), { route: WIDE_ROUTE, fixture: "worst" });
		const entry = page.locator('[data-entry="content-worst-4"]');
		await entry.waitFor();
		await entry.scrollIntoViewIfNeeded();
		const content = await entry.innerText();
		for (const sample of ["veryLongOptionName", "diff --git a/src/reader.ts", "王秀英", "نور الهدى", "👩🏽‍💻"]) {
			assert.ok(content.includes(sample), `the rendered entry retains ${sample}`);
		}
		for (const width of [320, 1600]) {
			await page.setViewportSize({ width, height: 900 });
			const state = await page.evaluate(() => ({
				pageWidth: document.documentElement.scrollWidth,
				viewportWidth: innerWidth,
				entryWidth: document.querySelector<HTMLElement>('[data-entry="content-worst-4"]')!.getBoundingClientRect().width,
			}));
			assert.ok(state.pageWidth <= state.viewportWidth, `content does not widen the page at ${width}px: ${JSON.stringify(state)}`);
			assert.ok(state.entryWidth > 0, `content entry remains laid out at ${width}px`);
		}
	});

	test(`transcript content ${engine}: 48k tool output stays in its block at 320 px and desktop width`, { skip: engineSkip(engine) }, async (t) => {
		const page = await open(t, engine, type, path(), { route: WORST_ROUTE, fixture: "worst" });
		const tool = page.locator('.tool[data-result-entry="content-worst-3"]');
		await tool.waitFor();
		const head = tool.locator(".tool-head");
		if ((await head.getAttribute("aria-expanded")) !== "true") await head.click();
		const outSection = tool.locator('details[data-tool-section="output"]');
		await outSection.waitFor();
		if (!(await outSection.evaluate((d) => (d as HTMLDetailsElement).open))) await outSection.locator("summary").click();
		await page.waitForFunction(() => [...document.querySelectorAll('.tool-body details[data-tool-section="output"] pre')].some((element) => element.textContent?.length === 48_000));
		type Box = { length: number; clientWidth: number; scrollWidth: number; clientHeight: number; scrollHeight: number; main: number; viewport: number };
		type Probe = { measure: () => Box; atResize?: Box };
		// The Output body's box, measured in the page. At the resize event the App has not yet reacted to the new width
		// (its update is asynchronous), so that sample is the layout CSS gives alone; the second follows the App's layout.
		await page.evaluate(() => {
			(window as unknown as { __toolBox: Probe }).__toolBox = {
				measure: () => {
					const body = document.querySelector<HTMLElement>('.tool[data-result-entry="content-worst-3"] details[data-tool-section="output"] .tool-section-body')!;
					const pre = [...body.querySelectorAll("pre")].at(-1);
					return { length: pre?.textContent?.length ?? 0, clientWidth: body.clientWidth, scrollWidth: body.scrollWidth, clientHeight: body.clientHeight, scrollHeight: body.scrollHeight, main: Math.round(document.querySelector(".main-slot")!.getBoundingClientRect().width), viewport: innerWidth };
				},
			};
		});
		for (const width of [320, 1600]) {
			await page.evaluate(() => {
				const probe = (window as unknown as { __toolBox: Probe }).__toolBox;
				probe.atResize = undefined;
				addEventListener("resize", () => { probe.atResize = probe.measure(); }, { once: true });
			});
			await page.setViewportSize({ width, height: 900 });
			const atResize = await page.waitForFunction(() => (window as unknown as { __toolBox: Probe }).__toolBox.atResize).then((handle) => handle.jsonValue() as Promise<Box>);
			await page.waitForFunction(([w, phone]) => innerWidth === w && document.querySelector(".app")!.classList.contains("side-overlay") === (w <= phone), [width, PHONE_BREAKPOINT_PX] as const);
			const settled = await page.evaluate(() => (window as unknown as { __toolBox: Probe }).__toolBox.measure());
			for (const [moment, result] of [["at the resize", atResize], ["after the App's layout", settled]] as const) {
				const where = `${moment} to ${width} px: ${JSON.stringify(result)}`;
				assert.equal(result.length, 48_000, `the complete tool result loads inline in its Output section ${where}`);
				assert.ok(result.scrollHeight > result.clientHeight, `the output section contains the long output in its own scroller ${where}`);
				assert.ok(result.scrollWidth <= result.clientWidth, `the output does not widen its own scroller ${where}`);
			}
			assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `the page does not scroll sideways at ${width} px`);
		}
	});
}
