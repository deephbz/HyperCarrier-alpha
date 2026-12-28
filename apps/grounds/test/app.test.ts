// The first minutes on an empty Pi, in a browser: nothing stands, the person says what they have going, a session is
// made and hears it, and what it puts on the map appears by itself (skipped without PI_ROAM_BROWSER_TESTS=1 and
// CHROMIUM_BIN; `PI_ROAM_SHOTS=<folder>/` keeps pictures).
import "../../../scripts/test/home.mjs";
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { makeThing, makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { BROWSER_SKIP, callAnswer, DESKTOP, openPage, owner, PHONE, SHOTS, TEST_MODEL_PROVIDER, testModelProvider } from "@earendil-works/pi-roam/v1/testing";
import { GroundsKind } from "../contract.ts";

const HOME = resolve(import.meta.dirname, "..");
const WORDS = "The roof leaks, and the choir sings in March.";
const SORT = callAnswer("codemode", {
	code: `const G = "hc__grounds__grounds__"; const seen = await tools[G + "look"]({}); const [dump] = seen.inbox.dumps;
await tools[G + "change"]({ why: "What you poured in", areas: [{ id: "house", name: "House", row: 0, col: 0 }], lanes: [{ id: "house", name: "House", area: "house" }],
	items: [{ id: "roof", area: "house", kind: "project", state: "go", title: "The leaking roof", source: "your words" }], dump: { id: dump.id, reply: "The roof stands under House" } });
return tools[G + "publish"]({ lane: "house", doing: "Sorting", entries: [{ id: "call", kind: "do", title: "Call a roofer", item: "roof", how: "Any of the three.", late: "Rain comes in.", time: "5 minutes", stalls: "The offer" }] });`,
});

describe("Grounds on an empty Pi", { skip: BROWSER_SKIP }, () => {
	for (const [look, viewport] of [["desktop", DESKTOP], ["phone", PHONE]] as const)
		it(`starts from one message, on a ${look}`, async () => {
			const page = await openPage({
				plugins: [HOME, TEST_MODEL_PROVIDER], viewport,
				as: async (server) => {
					const person = await owner(server, context);
					await server.host.root(async (root) => testModelProvider(server, { workspace: await (await root.get(Things, {})).pi({}, root), by: person, script: [SORT, "Done.", "Done."] }, root), context);
					return person;
				},
			}, context);
			const { browser } = page;
			const shot = async (name: string) => {
				if (SHOTS) await browser.screenshot(join(SHOTS, `${name}-${look}.png`));
			};
			try {
				await page.open("/?app=hc.grounds.app");
				await browser.wait(`document.querySelector("[data-grounds-start]") !== null`);
				await shot("start");
				await browser.click("[data-grounds-first]");
				await browser.call("Input.insertText", { text: WORDS });
				await browser.wait(`document.querySelector("[data-grounds-begin]:not([disabled])") !== null`);
				await browser.click("[data-grounds-begin]");
				await browser.wait(`document.querySelector("[data-grounds]")?.textContent.includes("House")`);
				await browser.wait(`document.querySelector("[data-grounds]").textContent.includes("Call a roofer")`);
				await shot("sorted");
				assert.equal(await browser.evaluate("document.documentElement.scrollWidth <= innerWidth"), true);
				assert.deepEqual(browser.errors, []);
				assert.deepEqual(page.server.errors, []);
			} catch (error) {
				await shot("failed");
				throw new Error(`${String(error)}\n${String(await browser.evaluate("document.body.innerText"))}\n${JSON.stringify(page.server.errors)}`);
			} finally {
				await page.close(context);
			}
		});

	it("opens the Grounds of Pi, never another's; asks for a model or a session; what was said over the example begins the real one", async () => {
		let named = "";
		const page = await openPage({
			plugins: [HOME], viewport: PHONE,
			as: async (server) => {
				const me = await owner(server, context);
				await server.host.root(async (root) => {
					const things = await root.get(Things, {}), by = { kind: "person", person: me.person } as const;
					const project = (await makeWorkspace(things, Project, { workspace: await things.pi({}, root), name: "A project", input: { folder: tmpdir() }, by }, root)).workspace;
					named = (await makeWorkspace(things, SessionWorkspace, { workspace: project, name: "The one I have", input: {}, by }, root)).workspace;
					await makeThing(things, GroundsKind, { workspace: named as never, name: "Of a guest", input: {}, by }, root);
				}, context);
				return me;
			},
		}, context);
		const { browser } = page;
		const shot = async (name: string) => {
			if (SHOTS) await browser.screenshot(join(SHOTS, `${name}-phone.png`));
		};
		try {
			await page.open("/?app=hc.grounds.app");
			await browser.wait(`document.querySelector("[data-grounds-no-model]") !== null`);
			await browser.wait(`document.querySelector("[data-grounds-sample]:not([disabled])") !== null`);
			await browser.click("[data-grounds-sample]");
			await browser.wait(`document.querySelectorAll(".hex").length > 5`);
			await browser.click("[data-whole]");
			await browser.call("Input.insertText", { text: WORDS });
			await browser.wait(`document.querySelector('[data-a="dump"]').hidden === false`);
			await browser.click('[data-a="dump"]');
			await browser.wait(`document.querySelector(".g-basket").textContent.includes("Nobody hears an example")`);
			await browser.click('[data-a="clear-sample"]');
			await browser.wait(`document.querySelector("[data-grounds-first]")?.value === ${JSON.stringify(WORDS)}`);
			assert.equal(await browser.evaluate(`document.querySelector("[data-grounds-begin]").disabled`), true);
			await browser.wait(`[...document.querySelectorAll("[data-grounds-keeper] option")].some((one) => one.textContent === "The one I have")`);
			await browser.evaluate(`(() => { const s = document.querySelector("[data-grounds-keeper]"); s.value = ${JSON.stringify("NAMED")}; s.dispatchEvent(new Event("change", { bubbles: true })); })()`.replace("NAMED", named));
			await browser.wait(`document.querySelector("[data-grounds-begin]:not([disabled])") !== null`);
			await browser.click("[data-grounds-begin]");
			await browser.wait(`document.querySelector(".g-basket .became")?.textContent.includes("not sorted yet")`);
			await browser.wait(`document.querySelector("[data-grounds-keep]") === null`);
			// Who keeps it can be changed later, from the keys.
			await browser.click('.g-head [data-a="keys"]');
			await browser.click('[data-a="who-keeps"]');
			await browser.wait(`document.querySelector("[data-grounds-keep] select")?.value === ${JSON.stringify(named)}`);
			assert.match(String(await browser.evaluate(`document.querySelector("[data-grounds-keep]").textContent`)), /^Which session keeps it/, "a session inside a project counts");
			await browser.wait(`!document.querySelector('[data-a="dump"]').textContent.includes("Sending")`);
			await shot("keeper");
			assert.deepEqual(browser.errors, []);
		} finally {
			await page.close(context);
		}
	});
});
