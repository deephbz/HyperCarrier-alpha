// The front door in a browser against a Pi of its own (skipped without PI_ROAM_BROWSER_TESTS=1 and CHROMIUM_BIN): Home,
// the rail in its three forms, the key, Settings, and a session that can't be opened. `PI_ROAM_SHOTS=<folder>/` keeps
// its pictures.
import "../../../scripts/test/home.mjs";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, describe, it } from "node:test";
import {
	type Ctx,
	BACKGROUND_CONTEXT as context,
	type PiRoamPrincipal,
	type SessionId,
	sessionOf,
	sleep,
	type ThingId,
	until,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { type WidgetId, WidgetKind } from "@earendil-works/pi-roam/v1/html-widgets";
import type { ModelId } from "@earendil-works/pi-roam/v1/providers";
import { makeThing, makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionControl, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	BROWSER_SKIP,
	callAnswer,
	DESKTOP,
	ids,
	type OpenedPage,
	openPage,
	owner,
	PHONE,
	SHOTS,
	TEST_MODEL_PROVIDER,
	testModelProvider,
	type Viewport,
} from "@earendil-works/pi-roam/v1/testing";
import { writeApps } from "./apps.ts";

const HOME = resolve(import.meta.dirname, "..");
const GARDEN = resolve(HOME, "../garden");
const GROUNDS = resolve(HOME, "../grounds");
const WAVE = ["...y...", ".c.y.b.", "cc.y.bb", ".c.y.b.", "...y..."];
const APPS = ["pi.coding.app", "hc.ampi.app", "hc.studies.app", { app: "test.voice.desk", glyph: WAVE }];
const ROW = "[data-front-door-row]";
const CARD = "a[data-front-door-top]";
const NARROW: Viewport = { width: 1000, height: 700, phone: false };

const folder = await mkdtemp(join(tmpdir(), "hc-home-"));
const plugins = [HOME, GARDEN, GROUNDS, TEST_MODEL_PROVIDER, ...(await writeApps(folder))];
after(() => rm(folder, { recursive: true, force: true }));

type World = {
	session: SessionId;
	ask: (count: number) => Promise<void>;
	work: () => Promise<void>;
	settings: (over?: object) => Promise<void>;
};

/** A page over a Pi with a project of sessions, the top session, a board, and this plugin's settings. */
async function open(
	viewport: Viewport,
	colorScheme: "light" | "dark" = "light",
	script = [callAnswer("bash", { command: "sleep 30" }), "Done."],
): Promise<OpenedPage & { world: World }> {
	let world: World | undefined;
	const page = await openPage(
		{
			plugins,
			viewport,
			colorScheme,
			as: async (server) => {
				const person = await owner(server, context);
				const by = { kind: "person", person: person.person } as const;
				const { place, session, widget } = await server.host.root(async (ctx) => {
					const things = await ctx.get(Things, {});
					const make = async (name: string) =>
						sessionOf(
							(
								await makeWorkspace(
									things,
									SessionWorkspace,
									{ workspace: place, name, input: { model }, by },
									ctx,
								)
							).workspace,
						);
					const pi = await things.pi({}, ctx);
					const input = { folder: ids.folder(folder) };
					const faux = await testModelProvider(
						server,
						{ workspace: pi, by: person, script },
						ctx,
					);
					const model = { provider: faux, model: "faux-1" as ModelId, thinking: "off" } as const;
					const place = (await makeWorkspace(things, Project, { workspace: pi, name: "Garden", input, by }, ctx))
						.workspace;
					const session = await make("Chief of Staff");
					for (let n = 1; n <= 40; n++) await make(`Lead ${n}`);
					const board = {
						workspace: session as never as WorkspaceId,
						name: "Board",
						input: { html: "<p>Board</p>" },
						by,
					};
					const widget = (await makeThing(things, WidgetKind, board, ctx)).thing;
					return { place, session, widget };
				}, context);
				void place;
				const settings = (over: object = {}) =>
					writeFile(
						join(server.dataDir, "hc.home.json"),
						JSON.stringify({
							top: { session, board: { workspace: session, widget }, ...over },
							apps: APPS,
						}),
						{ mode: 0o600 },
					);
				await settings();
				world = {
					session,
					settings,
					ask: (count) =>
						server.host.root(async (ctx: Ctx<PiRoamPrincipal>) => {
							const at = { workspace: session as never as WorkspaceId, thing: widget as ThingId as WidgetId };
							const held = await ctx.get(WidgetKind.contract, at);
							const { value } = await until(held.widgetState!, (state) => state !== undefined, ctx);
							const ops = [
								...Object.keys(value).map((key) => ["d", [key]]),
								...Array.from({ length: count }, (_, n) => [
									"s",
									[`entry:a/x${n}`],
									{ kind: "do", stalls: "x" },
								]),
								["s", ["entry:a/later"], { kind: "choose" }],
							];
							await held.changeState!({ ops }, ctx);
						}, context),
					work: () =>
						server.host.root(async (ctx) => {
							const control = await ctx.get(SessionControl, { session });
							const author = { ...by, name: "Test" };
							await control.send(
								{ text: "Go.", requestId: `go-${Date.now()}`, whenBusy: "followUp", author },
								ctx,
							);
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
	await browser.evaluate("document.fonts.ready.then(() => new Promise((done) => setTimeout(done, 400)))");
	await browser.screenshot(join(SHOTS, `${name}.png`));
};
const pressKey = async ({ browser }: OpenedPage, letter: "j" | "k" = "j") => {
	const upper = letter.toUpperCase();
	const key = { key: letter, code: `Key${upper}`, windowsVirtualKeyCode: upper.charCodeAt(0), modifiers: 4 };
	await browser.call("Input.dispatchKeyEvent", { type: "rawKeyDown", ...key });
	await browser.call("Input.dispatchKeyEvent", { type: "keyUp", ...key });
};
const seen = (selector: string) =>
	`(() => { const e = document.querySelector(${JSON.stringify(selector)}); if (!e) return false; const r = e.getBoundingClientRect(); const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return r.width > 0 && e.contains(hit); })()`;
const count = `document.querySelector("${ROW}")?.getAttribute("aria-label")`;
const clean = (page: OpenedPage) => {
	assert.deepEqual(page.browser.errors, []);
	assert.deepEqual(page.server.errors, []);
};

describe("the front door", { skip: BROWSER_SKIP }, () => {
	for (const [look, viewport] of [
		["desktop", DESKTOP],
		["phone", PHONE],
	] as const)
		for (const scheme of ["light", "dark"] as const)
			it(`Home on a ${look}, ${scheme}`, async () => {
				const page = await open(viewport, scheme);
				const { browser, world } = page;
				try {
					await page.open("/?app=hc.home.app");
					await browser.wait(`document.querySelectorAll("[data-front-door-app]").length === 4`);
					await browser.wait(
						`document.querySelector("[data-front-door-line]").textContent === "Nothing waiting for you"`,
					);
					await shot(page, `home-${look}-${scheme}-0`);
					await world.ask(6);
					await browser.wait(
						`document.querySelector("[data-front-door-line]").textContent === "6 waiting for you"`,
					);
					await world.work();
					await browser.wait(
						`document.querySelector("[data-front-door-state]")?.dataset.frontDoorState === "working"`,
					);
					await shot(page, `home-${look}-${scheme}`);
					assert.equal(await browser.evaluate("document.documentElement.scrollWidth <= innerWidth"), true);
					await browser.click(CARD);
					await browser.wait(`location.pathname.includes("${world.session}")`);
					await browser.wait(`document.querySelector("[data-coding-app]") !== null`);
					clean(page);
				} finally {
					await page.close(context);
				}
			});

	it("the rail on a desktop: first, fixed, also collapsed; no app it has on Home", async () => {
		const page = await open(DESKTOP);
		const { browser, world } = page;
		try {
			await world.ask(12);
			await page.open("/?app=pi.coding.app");
			await browser.wait(`${count} === "Chief of Staff, 12 waiting for you"`);
			await browser.wait(`document.querySelector("[data-ampi-open]") !== null`);
			for (const gone of ["[data-ampi-open]", "[data-studies-open]"])
				assert.equal(await browser.evaluate(`document.querySelector("${gone}").getClientRects().length`), 0);
			// These settings leave Gardens out: its row stays.
			await browser.wait(seen("[data-gardens-open]"));
			const top = () => browser.evaluate<number>(`document.querySelector("${ROW}").getBoundingClientRect().top`);
			const before = await top();
			assert.equal(
				await browser.evaluate(
					`document.querySelector("${ROW}").getBoundingClientRect().bottom <= document.querySelector("[data-coding-rail-actions]").getBoundingClientRect().top`,
				),
				true,
			);
			await shot(page, "rail-desktop");
			await browser.click(ROW);
			await browser.wait(`document.querySelector("${ROW}").getAttribute("aria-current") === "page"`);
			await browser.wait(`document.querySelector("[data-coding-rail-scroll]").scrollHeight > 1200`);
			await browser.settled("[data-coding-app]");
			await shot(page, "rail-desktop-session");
			await browser.evaluate(`document.querySelector("[data-coding-rail-scroll]").scrollTop = 600`);
			assert.equal(
				await browser.evaluate(`document.querySelector("[data-coding-rail-scroll]").scrollTop > 300`),
				true,
			);
			assert.equal(await top(), before);
			await shot(page, "rail-desktop-scrolled");
			await browser.click("[data-coding-rail-collapse]");
			await browser.wait(`document.querySelector("[data-coding-compact-top]") !== null`);
			await browser.wait(seen(ROW));
			assert.equal(
				await browser.evaluate(
					`document.querySelector("${ROW}").getBoundingClientRect().bottom <= document.querySelector("[data-coding-compact-top]").getBoundingClientRect().top`,
				),
				true,
			);
			await shot(page, "rail-compact");
			await world.work();
			await browser.wait(`document.querySelector("${ROW}").dataset.frontDoorRow === "working"`);
			await shot(page, "rail-compact-working");
			await browser.click("[data-coding-rail-collapse]");
			await browser.wait(`document.querySelector("[data-coding-compact-top]") === null`);
			assert.equal(await browser.evaluate(`document.querySelectorAll("${ROW}").length`), 1);
			// The Pi mark goes to `/`, which the owner's Start app draws: Pi's own until they choose this one.
			assert.equal(
				await browser.evaluate(`document.querySelector("[data-coding-pi-mark]").getAttribute("href")`),
				"/",
			);
			clean(page);
		} finally {
			await page.close(context);
		}
	});

	it("a long name and a dark, narrow window", async () => {
		const page = await open(NARROW, "dark");
		const { browser, world } = page;
		const title = "Chief of Staff for everything that has a very long name indeed";
		try {
			await world.settings({ title });
			await world.ask(99);
			await page.open("/?app=hc.home.app");
			await browser.wait(`document.querySelector("${CARD}")?.textContent.includes("99 waiting")`);
			await shot(page, "home-long-dark");
			await page.open("/?app=pi.coding.app");
			await browser.wait(`${count}?.startsWith("${title}, 99")`);
			await world.work();
			await browser.wait(`document.querySelector("${ROW}").dataset.frontDoorRow === "working"`);
			await shot(page, "rail-long-dark");
			assert.equal(
				await browser.evaluate(
					`document.querySelector("${ROW}").scrollWidth <= document.querySelector("${ROW}").clientWidth`,
				),
				true,
			);
			clean(page);
		} finally {
			await page.close(context);
		}
	});

	it("the phone's drawer: first, and it closes on a press", async () => {
		const page = await open(PHONE);
		const { browser, world } = page;
		try {
			await world.ask(3);
			await page.open("/?app=pi.coding.app");
			await browser.click("[data-coding-rail-open]");
			await browser.wait(seen(ROW));
			await browser.settled("[data-coding-drawer]");
			await shot(page, "rail-phone");
			await browser.click(ROW);
			await browser.wait(`location.pathname.includes("${world.session}")`);
			await browser.wait(`document.querySelector("[data-coding-drawer]") === null`);
			clean(page);
		} finally {
			await page.close(context);
		}
	});

	it("the key works from every page, and Settings leads to Pi's own Home", async () => {
		const page = await open(DESKTOP);
		const { browser, world } = page;
		try {
			for (const from of ["/?app=hc.home.app", "/?app=hc.ampi.app", "/?app=pi.coding.app", "/"]) {
				await page.open(from);
				await browser.wait(
					`document.querySelector("[data-front-door], [data-stand-in], [data-coding-app], [data-home-view]") !== null`,
				);
				// The key does nothing until the session is known to be there, as for a person too quick for the page.
				while (!(await browser.evaluate(`location.pathname.includes("${world.session}")`))) {
					await pressKey(page);
					await sleep(200, context);
				}
			}
			// ⌘K has it too, by its short name.
			await page.open("/?app=hc.ampi.app");
			await browser.wait(`document.querySelector("[data-stand-in]") !== null`);
			await pressKey(page, "k");
			await browser.wait(`document.activeElement?.matches("input, [role=combobox]")`);
			await browser.call("Input.insertText", { text: "cos" });
			await browser.wait(`document.querySelector("[role=option]")?.textContent.includes("Open Chief of Staff")`);
			await shot(page, "menu");
			await browser.enter();
			await browser.wait(`location.pathname.includes("${world.session}")`);
			await page.open("/?app=hc.home.app");
			await browser.click("[data-front-door-settings]");
			await browser.wait(`document.querySelector("[data-front-door-original]") !== null`);
			await browser.settled("[data-coding-app]");
			await shot(page, "settings");
			await browser.click("[data-front-door-original]");
			await browser.wait(`document.querySelector("[data-home-view]") !== null`);
			clean(page);
		} finally {
			await page.close(context);
		}
	});

	it("without a board, counts the questions in the session's garden", async () => {
		const source = `export default <Garden title="Trip"><Ask id="day" title="Which day?" by="2099-01-01" /><Ask id="way" title="Train or car?" options={["Train", "Car"]} /></Garden>;`;
		const code = `await tools.hc__garden__garden__make({ source: ${JSON.stringify(source)}, message: "Two questions" });`;
		const page = await open(DESKTOP, "light", [callAnswer("codemode", { code }), "Planted."]);
		const { browser, world } = page;
		const line = (words: string) =>
			browser.wait(`document.querySelector("[data-front-door-line]")?.textContent === "${words}"`);
		try {
			await world.settings({ session: world.session, board: undefined, title: "Chief of Staff" });
			await page.open("/?app=hc.home.app");
			await browser.wait(`document.querySelector("${CARD}[href]") !== null`);
			await sleep(1_000, context);
			// Without a garden there is no number, not a zero.
			assert.equal(await browser.evaluate(`document.querySelector("[data-front-door-line]")?.textContent ?? ""`), "");
			await world.work();
			await line("2 waiting for you");
			clean(page);
		} finally {
			await page.close(context);
		}
	});

	it("counts what waits in the Grounds the session keeps, from its day on", async () => {
		const entry = (id: string, parts: object) => ({ id, kind: "do", title: id, item: "trip", how: "Call them.", late: "No seat.", time: "5 minutes", ...parts });
		const code = `const G = "hc__grounds__grounds__"; await tools[G + "make"]({});
await tools[G + "change"]({ why: "A trip", areas: [{ id: "away", name: "Away", row: 0, col: 0 }], items: [{ id: "trip", area: "away", title: "Trip", source: "a talk" }], lanes: [{ id: "away", name: "Away", area: "away" }] });
await tools[G + "publish"]({ lane: "away", doing: "Booking", entries: ${JSON.stringify([entry("now", { by: "2020-01-01" }), entry("held", { stalls: "The seats" }), entry("far", { by: "2099-01-01" }), entry("calm", {})])} });`;
		const page = await open(DESKTOP, "light", [callAnswer("codemode", { code }), "Planted."]);
		const { browser, world } = page;
		try {
			await world.settings({ session: world.session, board: undefined, title: "Chief of Staff" });
			await page.open("/?app=hc.home.app");
			await browser.wait(`document.querySelector("${CARD}[href]") !== null`);
			await world.work();
			await browser.wait(`document.querySelector("[data-front-door-line]")?.textContent === "2 waiting for you"`);
			clean(page);
		} finally {
			await page.close(context);
		}
	});

	it("a session that isn't there, and settings that aren't: nothing false, no dead button", async () => {
		const page = await open(DESKTOP);
		const { browser, world } = page;
		try {
			await world.settings({ session: "01a00000-0000-7000-8000-000000000000", board: undefined });
			await page.open("/?app=hc.home.app");
			await browser.wait(`document.querySelector('[data-front-door-top="gone"]') !== null`);
			assert.equal(await browser.evaluate(`document.querySelector("${CARD}[href]")`), null);
			await shot(page, "home-gone");
			await page.open("/?app=pi.coding.app");
			await browser.wait(`document.querySelector("[data-coding-rail-actions]") !== null`);
			await sleep(1_000, context);
			assert.equal(await browser.evaluate(`document.querySelector("${ROW}")`), null);
			// Repaired while the page is open.
			await world.settings();
			await browser.wait(seen(ROW));
			// As a Pi that has the plugin and no settings: every app on Home, Coding's rail as it was.
			await rm(join(page.server.dataDir, "hc.home.json"));
			await browser.wait(`document.querySelector("${ROW}") === null`);
			await browser.wait(seen("[data-ampi-open]"));
			await page.open("/?app=hc.home.app");
			await browser.wait(`document.querySelectorAll("[data-front-door] [data-app-tile]").length >= 4`);
			assert.equal(await browser.evaluate(`document.querySelector("[data-front-door-top]")`), null);
			await shot(page, "home-unset");
			assert.deepEqual(browser.errors, []);
		} finally {
			await page.close(context);
		}
	});
});
