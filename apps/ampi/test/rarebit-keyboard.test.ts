import "./bound.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { ENGINES, open } from "./resize-edges-fixture.ts";
import { KEYMAP } from "../web/src/keymap.ts";
import { chromiumCase, engineSkip } from "./engines.ts";

for (const [engine, type, path] of ENGINES) {
  test(`Rarebit keyboard jump ${engine}: prompt steps choose the target and focus its panel message`, { skip: engineSkip(engine) }, async (t) => {
    const page = await open(t, engine, type, path(), { route: "#/h/devbox/t/pi%3Asess-asks?e=asks-u40" });
    const transcript = page.locator(".transcript-frame > .scroll");
    await transcript.focus();
    await page.keyboard.press("]");
    await page.keyboard.press("]");
    const prompt = page.locator('.prompt-head .q');
    await prompt.waitFor({ state: "attached" });
    await page.keyboard.press("r");
    await page.locator('.panel[data-panel-name="rarebit"]').waitFor();
    const target = page.locator(".panel [data-rarebit].rb-target");
    await target.waitFor();
    // The header follows the place a frame after each step, so it is read once the jump has landed.
    const expected = await prompt.getAttribute("href");
    assert.ok(expected);
    const entry = new URL(expected!, page.url()).hash.match(/[?&]e=([^&]+)/)?.[1];
    assert.equal(await target.getAttribute("data-rarebit"), decodeURIComponent(entry ?? ""));
    await page.waitForFunction(() => document.activeElement?.matches(".panel [data-rarebit].rb-target"));
  });
}

test("Rarebit late reveal does not steal newer Composer focus", chromiumCase, async (t) => {
  const [engine, type, path] = ENGINES[0]!;
  const page = await open(t, engine, type, path(), { route: "#/h/devbox/t/pi%3Asess-asks?e=asks-u40" });
  const queued: (() => void)[] = [];
  let intercepted!: () => void;
  const sawRarebit = new Promise<void>((resolve) => { intercepted = resolve; });
  await page.routeWebSocket("**/ws", (ws) => {
    const server = ws.connectToServer();
    ws.onMessage((raw) => server.send(raw));
    server.onMessage((raw) => {
      const frame = JSON.parse(String(raw));
      if (frame.t === "snap" && Array.isArray(frame.value?.items)) {
        queued.push(() => ws.send(raw));
        intercepted();
      } else ws.send(raw);
    });
  });
  await page.reload();
  await page.locator(".transcript-frame > .scroll").waitFor();
  await page.locator(".transcript-frame > .scroll").focus();
  await page.keyboard.press("r");
  await sawRarebit;
  const composer = page.locator('[data-region="composer"] textarea');
  await composer.focus();
  await composer.fill("keep focus");
  for (const release of queued) release();
  await page.locator('.panel [data-rarebit].rb-target').waitFor();
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  await page.waitForFunction(() => document.querySelector<HTMLTextAreaElement>('[data-region="composer"] textarea')?.value === "keep focus");
  assert.equal(await page.evaluate(() => (document.activeElement as HTMLTextAreaElement | null)?.getAttribute("data-region") ?? document.activeElement?.closest("[data-region]")?.getAttribute("data-region")), "composer");
});

// `r` before the transcript renders (a late history reply, as on a loaded runner): no rendered entry gives the place,
// so the jump takes the place the transcript is about to show, and Rarebit does not open without a target.
test("Rarebit jump before the transcript renders targets the place it will show", chromiumCase, async (t) => {
  const [engine, type, path] = ENGINES[0]!;
  const page = await open(t, engine, type, path(), { route: "#/h/devbox/t/pi%3Asess-asks?e=asks-u40" });
  const held: (() => void)[] = [];
  let hold = true;
  await page.routeWebSocket("**/ws", (ws) => {
    const server = ws.connectToServer();
    ws.onMessage((raw) => server.send(raw));
    server.onMessage((raw) => {
      const frame = JSON.parse(String(raw));
      if (hold && Array.isArray(frame.value?.entries)) held.push(() => ws.send(raw));
      else ws.send(raw);
    });
  });
  await page.reload();
  await page.locator(".transcript-frame > .scroll").waitFor();
  assert.equal(await page.locator(".transcript-frame > .scroll [data-entry]").count(), 0, "the transcript has not rendered");
  await page.locator(".transcript-frame > .scroll").focus();
  await page.keyboard.press("r");
  await page.locator('.panel[data-panel-name="rarebit"]').waitFor();
  assert.match(decodeURIComponent(page.url()), /[?&]e=asks-u40(&|$)/, "the jump keeps the linked entry");
  hold = false;
  for (const release of held) release();
  await page.locator(".panel [data-rarebit].rb-target").waitFor();
});

test("Rarebit prompt jump appears in help and the command palette", () => {
  const binding = KEYMAP.find((entry) => entry.id === "rarebit.jump")!;
  assert.equal(binding.code, "KeyR");
  assert.equal(binding.region, "transcript");
  assert.equal(binding.label, "Show this prompt in Rarebit");
  assert.equal(binding.palette, true);
});
