// The garden whole, in a Pi of its own with a scripted model: an agent plants and tends, a person reads, notes and
// answers, on a desktop and on a phone (skipped without PI_ROAM_BROWSER_TESTS=1 and CHROMIUM_BIN).
// `PI_ROAM_SHOTS=<folder>/` keeps its pictures.
import "../../../scripts/test/home.mjs";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, describe, it } from "node:test";
import { BACKGROUND_CONTEXT as context, sessionOf } from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import type { ModelId } from "@earendil-works/pi-roam/v1/providers";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionControl, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { BROWSER_SKIP, callAnswer, DESKTOP, ids, type OpenedPage, openPage, owner, PHONE, SHOTS, TEST_MODEL_PROVIDER, testModelProvider, type Viewport } from "@earendil-works/pi-roam/v1/testing";

const HOME = resolve(import.meta.dirname, "..");
const DINNER = await readFile(join(HOME, "examples/dinner.jsx"), "utf8");
const folder = await mkdtemp(join(tmpdir(), "hc-garden-"));
after(() => rm(folder, { recursive: true, force: true }));

const PLANT = callAnswer("codemode", {
	code: `const { garden } = await tools.hc__garden__garden__make({ source: ${JSON.stringify(DINNER)}, message: "Three dishes" });
await tools.pi__things__workspace__open({ thing: garden });
return garden;`,
});
const GROW = callAnswer("tend_garden", {
	message: "The pot is a question now",
	edits: [
		{ old: 'title="Prep everything" state="doing"', new: 'title="Prep everything" state="done"' },
		{
			old: "Brown it, then braise until soft.",
			new: 'Brown it, then braise until soft.\n\t\t\t<Ask id="pot" title="Which pot?" options={[{ name: "Pressure cooker", gain: "35 minutes" }, { name: "Cast iron", gain: "Better crust", cost: "2 hours" }]} suggest="Pressure cooker" />',
		},
	],
});

type World = { path: string; say: (text: string) => Promise<void> };

async function open(viewport: Viewport, script: Parameters<typeof testModelProvider>[1]["script"], colorScheme: "light" | "dark" = "light"): Promise<OpenedPage & { world: World }> {
	let world: World | undefined;
	const page = await openPage(
		{
			plugins: [HOME, TEST_MODEL_PROVIDER],
			viewport,
			colorScheme,
			as: async (server) => {
				const person = await owner(server, context);
				const by = { kind: "person", person: person.person } as const;
				const { session, path } = await server.host.root(async (ctx) => {
					const things = await ctx.get(Things, {});
					const pi = await things.pi({}, ctx);
					const faux = await testModelProvider(server, { workspace: pi, by: person, script }, ctx);
					const model = { provider: faux, model: "faux-1" as ModelId, thinking: "off" } as const;
					const place = (await makeWorkspace(things, Project, { workspace: pi, name: "Kitchen", input: { folder: ids.folder(folder) }, by }, ctx)).workspace;
					const { workspace } = await makeWorkspace(things, SessionWorkspace, { workspace: place, name: "Dinner", input: { model }, by }, ctx);
					return { session: sessionOf(workspace), path: `/w/${pi}/${place}/${workspace}?app=pi.coding.app` };
				}, context);
				world = {
					path,
					say: (text) =>
						server.host.root(async (ctx) => {
							const control = await ctx.get(SessionControl, { session });
							await control.send({ text, requestId: `say-${text}`, whenBusy: "followUp", author: { ...by, name: "Ann" } }, ctx);
						}, context),
				};
				return person;
			},
		},
		context,
	);
	return { ...page, world: world! };
}

const shot = async ({ browser }: OpenedPage, name: string) => {
	if (!SHOTS) return;
	await browser.evaluate("document.fonts.ready.then(() => new Promise((done) => setTimeout(done, 500)))");
	await browser.screenshot(join(SHOTS, `${name}.png`));
};
const clean = (page: OpenedPage) => {
	assert.deepEqual(page.browser.errors, []);
	assert.deepEqual(page.server.errors, []);
};

describe("the garden", { skip: BROWSER_SKIP }, () => {
	it("teaches how to plant the first one", async () => {
		const page = await open(PHONE, []);
		try {
			await page.open("/?app=hc.garden.app");
			await page.browser.wait(`document.querySelector("[data-gardens-example] [data-part='cover']") !== null`);
			assert.equal(await page.browser.evaluate("document.documentElement.scrollWidth <= innerWidth"), true);
			await shot(page, "empty-phone");
			clean(page);
		} finally {
			await page.close(context);
		}
	});

	it("⌘K opens all gardens from anywhere", async () => {
		const page = await open(DESKTOP, []);
		const { browser } = page;
		try {
			await page.open("/?app=pi.coding.app");
			await browser.wait(`document.querySelector("[data-gardens-open]") !== null`);
			const key = { key: "k", code: "KeyK", windowsVirtualKeyCode: 75, modifiers: 4 };
			await browser.call("Input.dispatchKeyEvent", { type: "rawKeyDown", ...key });
			await browser.call("Input.dispatchKeyEvent", { type: "keyUp", ...key });
			await browser.wait(`document.activeElement?.matches("input, [role=combobox]")`);
			await browser.call("Input.insertText", { text: "gardens" });
			await browser.wait(`document.querySelector("[role=option]")?.textContent.includes("Open Gardens")`);
			await browser.enter();
			await browser.wait(`document.querySelector("[data-gardens-example]") !== null`);
			clean(page);
		} finally {
			await page.close(context);
		}
	});

	for (const [look, viewport, scheme] of [["desktop", DESKTOP, "light"], ["phone", PHONE, "dark"]] as const)
		it(`an agent plants and tends, a person notes and answers, on a ${look}`, async () => {
			const page = await open(viewport, [PLANT, "Planted.", GROW, "The pot is yours to pick.", "I heard you."], scheme);
			const { browser, world } = page;
			try {
				await page.open(world.path);
				await browser.wait(`document.querySelector("[data-coding-app]") !== null`);
				await world.say("Three dishes tonight.");
				await browser.wait(`document.querySelector("[data-garden-tended='1']") !== null`);
				await world.say("Which pot?");
				await browser.wait(`document.querySelector("[data-garden-tended='2']") !== null`);
				await shot(page, `transcript-${look}`);
				// From the transcript's line to the part.
				await browser.click("[data-garden-goto='pot']");
				await browser.wait(`document.querySelector("[data-garden='2'] [data-part='pot']") !== null`);
				await shot(page, `garden-${look}`);

				// A note on a part, one on words of it, an answer: they gather, and go as one message.
				await browser.click("[data-part='fish'] [aria-label^='Note on']");
				await browser.type("[data-garden-note-form] textarea", "Is ginger enough?");
				await browser.click("[data-garden-note-save]");
				await browser.wait(`document.querySelectorAll("[data-garden-note='draft']").length === 1`);
				await browser.evaluate(`(() => { const range = document.createRange(); range.selectNodeContents(document.querySelector("[data-part='greens'] [data-garden-text] p")); const now = getSelection(); now.removeAllRanges(); now.addRange(range); })()`);
				await browser.click("[data-garden-selection] button");
				await browser.type("[data-garden-selection] textarea", "Two minutes is short.");
				await shot(page, `note-${look}`);
				await browser.click("[data-garden-selection] [data-garden-note-save]");
				await browser.wait(`document.querySelectorAll("[data-garden-note='draft']").length === 2`);
				await browser.click("[data-part='pot'] [data-garden-answer]");
				await browser.wait(`document.querySelector("[data-garden='3']") !== null`);
				await shot(page, `gathered-${look}`);

				// A tick, and a passage rewritten in place.
				await browser.click("[data-part='greens'] [role='checkbox']");
				await browser.wait(`document.querySelector("[data-garden='4'] [data-part='greens'] [aria-checked='true']") !== null`);
				await browser.click("[data-part='belly'] [aria-label^='Edit ']");
				await browser.wait(`document.querySelector("[data-garden-edit]") !== null`);
				await browser.type("[data-garden-edit]", " Skim it.");
				await shot(page, `edit-${look}`);
				await browser.click("[data-garden-save]");
				await browser.wait(`document.querySelector("[data-garden='5'] [data-part='belly']")?.textContent.includes("Skim it.")`);
				// A note still being written goes along.
				await browser.click("[data-part='belly'] [aria-label^='Note on']");
				await browser.type("[data-garden-note-form] textarea", "How long?");
				await browser.click("[data-garden-send]");
				await browser.wait(`document.querySelectorAll("[data-garden-note='sent']").length === 3`);

				// The history, a version of it, and back to the turn a change came from.
				await browser.click("[data-garden-history]");
				await browser.wait(`document.querySelector("[data-garden-log='5']") !== null`);
				await shot(page, `history-${look}`);
				await browser.evaluate(`[...document.querySelectorAll("[data-garden-log] button")].find((one) => one.textContent === "Three dishes").click()`);
				await browser.wait(`document.querySelector("[data-garden] [role='status']")?.textContent.includes("#1") && document.querySelector("[data-part='pot']") === null`);
				await browser.evaluate(`[...document.querySelectorAll("button")].find((one) => one.textContent === "Back to now").click()`);
				await browser.wait(`document.querySelector("[data-part='pot']") !== null`);
				await browser.evaluate(`[...document.querySelectorAll("[data-garden] button")].find((one) => one.textContent === "Graph").click()`);
				await browser.wait(`document.querySelector("[data-garden] svg circle") !== null`);
				await browser.click("[aria-label='Close history']");
				await shot(page, `graph-${look}`);
				await browser.click("[data-garden-history]");
				await browser.click("[data-garden-turn]");
				await browser.wait(`document.querySelector("[data-garden-sent='3']") !== null`);
				await shot(page, `sent-${look}`);

				// Every garden, from its own words, and from there to this one.
				await page.open("/?app=hc.garden.app");
				await browser.wait(`document.querySelectorAll("[data-gardens-card]").length === 1`);
				await shot(page, `gardens-${look}`);
				assert.equal(await browser.evaluate("document.documentElement.scrollWidth <= innerWidth"), true);
				await browser.click("[data-gardens-card]");
				await browser.wait(`document.querySelector("[data-garden='5']") !== null`);
				clean(page);
			} finally {
				await page.close(context);
			}
		});
});
