// One page fixture for browser tests of real web/src code. A test names what the page serves (a component entry built
// in memory, or the whole App built with its own vite config) and the engine; the fixture builds once per file,
// launches each engine once per file, opens a fresh context per case, and routes the page's origin and hub socket.
// Every network request off the origin aborts. Cases stay engine-parametric through engines.ts: a case declares
// { skip: engineSkip(engine) }, or `chromiumCase` with its reason.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { chromium, webkit, type Browser, type BrowserContext, type BrowserContextOptions, type Page, type WebSocketRoute } from "playwright";
import { build, type PluginOption } from "vite";
import react from "@vitejs/plugin-react";
import { findChrome } from "../scripts/perf/browser.mjs";
import { catchAllRoute } from "./catch-all-route.ts";
import type { EngineName } from "./engines.ts";
import { loadBudget } from "./page-load.ts";

export const web = fileURLToPath(new URL("../web", import.meta.url));
export const ORIGIN = "http://localhost";
/** The import specifier of a web/src module, for a component entry's source text. */
export const src = (path: string) => JSON.stringify(join(web, "src", path));

type Built = { script: string; css: string };
type Output = { output: { type: string; fileName: string; code?: string; source?: string | Uint8Array }[] };
/** A component entry: React source text rendered into #root, or a web/src module with a call appended. */
export type Component = { kind: "component"; name: string; entry: string | { file: string; global: string; then: string }; built?: Promise<Built> };
/** The whole App, built from web/src with its own vite config. */
export type App = { kind: "app"; built?: Promise<Map<string, { body: string | Uint8Array; type: string }>> };

export const component = (name: string, entry: Component["entry"]): Component => ({ kind: "component", name, entry });
export const app = (): App => ({ kind: "app" });

const outputOf = (result: unknown) => (Array.isArray(result) ? result[0]! : result) as Output;

async function buildComponent(served: Component): Promise<Built> {
    const { name, entry } = served;
    const virtual = join(web, `${name}-test-entry.js`);
    const file = typeof entry === "string" ? virtual : entry.file;
    const plugins: PluginOption[] = typeof entry === "string" ? [react(), {
        name: `${name}-test`,
        resolveId: (id: string) => id === virtual ? `\0${virtual}` : undefined,
        load: (id: string) => id === `\0${virtual}` ? entry : undefined,
    }] : [];
    const output = outputOf(await build({
        configFile: false, root: web, logLevel: "silent", define: { "process.env.NODE_ENV": JSON.stringify("production") }, plugins,
        build: { write: false, minify: false, cssCodeSplit: false, lib: { entry: file, formats: ["iife"], name: typeof entry === "string" ? "ComponentTest" : entry.global } },
    }));
    const code = output.output.find((item) => item.type === "chunk")!.code!;
    const css = output.output.filter((item) => item.fileName.endsWith(".css")).map((item) => String(item.source)).join("\n");
    return { script: typeof entry === "string" ? code : `${code}\n${entry.then}`, css };
}

async function buildApp() {
    const output = outputOf(await build({ configFile: join(web, "vite.config.ts"), root: web, logLevel: "silent", build: { write: false, outDir: "dist" } }));
    const type = (name: string) => (name.endsWith(".js") ? "text/javascript" : name.endsWith(".css") ? "text/css" : name.endsWith(".html") ? "text/html" : "application/octet-stream");
    return new Map(output.output.map((item) => [`/${item.fileName}`, { body: item.code ?? item.source!, type: type(item.fileName) }]));
}

export type Launch = () => Promise<Browser>;
const LAUNCH: Record<EngineName, Launch> = {
    chromium: () => chromium.launch({ headless: true, executablePath: findChrome() }),
    webkit: () => webkit.launch({ headless: true }),
};
const browsers = new Map<Launch, Promise<Browser>>();
after(async () => { for (const browser of browsers.values()) await (await browser.catch(() => undefined))?.close(); });

export type PageOptions = {
    engine: EngineName;
    serve: Component | App;
    /** The page's default action timeout. */
    timeout: number;
    /** The navigation timeout; PAGE_LOAD_MS (page-load.ts) unless the file keeps a shorter one. */
    navigation?: number;
    /** Replaces the engine's default launch, e.g. a Chromium that shows classic scrollbars. Launched once per file. */
    launch?: Launch;
    origin?: string;
    /** Navigated after routing; null leaves the page blank for the case to navigate. */
    path?: string | null;
    /** A component page: window globals set before the component script runs. */
    globals?: Record<string, unknown>;
    /** A component page: markup before #root's place, e.g. a script that must run first. */
    head?: string;
    /** A component page: the body markup the script renders into. */
    body?: string;
    /** A component page: whether web/src/styles.css applies. */
    styles?: boolean;
    context?: BrowserContextOptions;
    /** Runs after routing and before navigation, e.g. addInitScript over the routed WebSocket. */
    init?: (page: Page) => Promise<unknown>;
    /** The hub: receives each page socket. Unset, sockets stay open and silent. */
    hub?: (client: WebSocketRoute) => void;
};

/** A fresh page serving `serve` on `origin`; its context closes when the case ends. `errors` collects page errors. */
export async function componentPage(t: TestContext, options: PageOptions): Promise<{ page: Page; context: BrowserContext; errors: string[] }> {
    const { serve, origin = ORIGIN, path = "/" } = options;
    const files = serve.kind === "app" ? await (serve.built ??= buildApp()) : undefined;
    const built = serve.kind === "component" ? await (serve.built ??= buildComponent(serve)) : undefined;
    const launch = options.launch ?? LAUNCH[options.engine];
    let browser = browsers.get(launch);
    if (!browser) browsers.set(launch, browser = launch());
    const context = await (await browser).newContext(options.context);
    t.after(() => context.close());
    const page = await context.newPage();
    page.setDefaultTimeout(options.timeout);
    if (options.navigation === undefined) loadBudget(page);
    else page.setDefaultNavigationTimeout(options.navigation);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const html = built && (() => {
        const styles = options.styles === false ? "" : readFileSync(join(web, "src/styles.css"), "utf8");
        const globals = Object.entries(options.globals ?? {}).map(([key, value]) => `window[${JSON.stringify(key)}] = ${JSON.stringify(value)};`).join("");
        return `<meta charset="utf-8"><style>${styles}\n${built.css}</style>${options.head ?? ""}${options.body ?? '<div id="root"></div>'}${globals ? `<script>${globals}</script>` : ""}<script src="/component.js"></script>`;
    })();
    await catchAllRoute(page, origin, (route) => {
        const { pathname } = new URL(route.request().url());
        if (built) {
            if (pathname === "/component.js") return route.fulfill({ contentType: "text/javascript; charset=utf-8", body: built.script });
            if (pathname === "/") return route.fulfill({ contentType: "text/html; charset=utf-8", body: html! });
            return route.abort();
        }
        const file = files!.get(pathname === "/" ? "/index.html" : pathname);
        return file ? route.fulfill({ status: 200, body: typeof file.body === "string" ? file.body : Buffer.from(file.body), contentType: file.type }) : route.abort();
    });
    await page.routeWebSocket("**/ws", options.hub ?? (() => {}));
    await options.init?.(page);
    if (path !== null) await page.goto(`${origin}${path}`);
    return { page, context, errors };
}
