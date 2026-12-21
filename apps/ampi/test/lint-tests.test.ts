// The test-code ratchet's sleep rule (scripts/lint-tests.cjs): which timers count as fixed waits. A timer is exempt as a
// deadline only when the promise also resolves on an event path outside every timer callback; a promise that only a
// timer settles is a fixed wait, whatever its callback does.
import "./bound.ts";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";

const { scan } = createRequire(import.meta.url)("../scripts/lint-tests.cjs") as { scan: (file: string, text: string) => { kind: string; at: string }[] };
const sleeps = (body: string) => scan("test/x.test.ts", `async function f(ev: Promise<void>, ws: { once(e: string, f: () => void): void }) { ${body} }`).filter((site) => site.kind === "sleep").length;

test("a promise that only a timer settles counts as a sleep, even when it rejects or races an event", () => {
	const shapes = {
		"plain sleep": "await new Promise((r) => setTimeout(r, 200));",
		"globalThis sleep": "await new Promise((r) => globalThis.setTimeout(r, 200));",
		"rejection swallowed by a catch": "await new Promise((_, reject) => setTimeout(() => reject(new Error('tick')), 200)).catch(() => {});",
		"setTimeout(reject) with a catch": "await new Promise((_r, reject) => setTimeout(reject, 200)).catch(() => {});",
		"soft race against a rejecting timer": "await Promise.race([ev, new Promise((_, rej) => setTimeout(() => rej(new Error()), 500))]).catch(() => undefined);",
		"resolve through an alias inside the timer": "await new Promise((res, rej) => { const done = res; setTimeout(() => { done(); rej(new Error('x')); }, 300); });",
	};
	for (const [shape, body] of Object.entries(shapes)) assert.equal(sleeps(body), 1, shape);
});

test("a timer that rejects while an event path resolves is a deadline, not a sleep", () => {
	const deadlines = {
		"listener resolves, timer rejects": "await new Promise<void>((resolve, reject) => { const timer = setTimeout(() => reject(new Error('no open')), 5000); ws.once('open', () => { clearTimeout(timer); resolve(); }); });",
		"resolve passed as the listener": "await new Promise<void>((resolve, reject) => { setTimeout(reject, 5000); ws.once('open', resolve); });",
		"alias resolves on the event": "await new Promise<void>((resolve) => { const done = resolve; setTimeout(() => { throw new Error('late'); }, 5000); ws.once('open', done); });",
	};
	for (const [shape, body] of Object.entries(deadlines)) assert.equal(sleeps(body), 0, shape);
});

// The ratchet is per file (scripts/lint-ratchet.cjs): a wait counts against its own file's allowance, never against
// the total, so a moved or offset wait fails at its new site.
const lint = createRequire(import.meta.url)("../scripts/lint-tests.cjs") as {
	scan: (file: string, text: string) => { kind: string; at: string }[];
	check: (found: { kind: string; at: string }[], baseline: Record<string, unknown>) => { failures: string[]; lowerable: string[] };
	combine: (main: Record<string, unknown>, extra?: Record<string, unknown>) => Record<string, Record<string, number>>;
	durableLowered: (counts: Record<string, Record<string, number>>, main: Record<string, unknown>, extra: Record<string, unknown>) => { rose: string[] };
	tally: (found: { kind: string; at: string }[]) => Record<string, Record<string, number>>;
};
const wait = "async function f(page: { waitForTimeout(ms: number): Promise<void> }) { await page.waitForTimeout(100); }";
const baseline = { launchOwners: [], waitForTimeout: { "test/old.test.ts": 1 }, sleep: {}, launch: {}, engineless: {} };

test("a wait moved into a clean file fails at its new site, though the total is unchanged", () => {
	const found = [...lint.scan("test/old.test.ts", "export {};"), ...lint.scan("test/new.test.ts", wait)];
	const { failures } = lint.check(found, baseline);
	assert.equal(failures.length, 1);
	assert.match(failures[0]!, /^waitForTimeout: rose above the per-file baseline in test\/new\.test\.ts 1\/0 \(1 in test code, baseline 1\)/);
	assert.match(failures[0]!, /\n {2}test\/new\.test\.ts:1:\d+$/);
});

test("a wait added to one file fails even when another file drops two", () => {
	const two = { ...baseline, waitForTimeout: { "test/old.test.ts": 2, "test/other.test.ts": 1 } };
	const found = [...lint.scan("test/other.test.ts", wait.replace("(100); }", "(100); await page.waitForTimeout(1); }"))];
	assert.equal(lint.check(found, two).failures.length, 1);
});

test("a deletion passes and is lowerable; an unchanged file passes", () => {
	assert.deepEqual(lint.check([], baseline), { counts: { waitForTimeout: {}, sleep: {}, launch: {}, engineless: {} }, failures: [], lowerable: ["waitForTimeout 1 -> 0"] });
	assert.deepEqual(lint.check(lint.scan("test/old.test.ts", wait), baseline).failures, []);
});

test("the durable baseline adds to main's per file, and its --lower refuses a file that rose", () => {
	const extra = { launchOwners: [], waitForTimeout: { "test/old.test.ts": 1, "test/durable.test.ts": 1 } };
	const sum = lint.combine(baseline, extra);
	assert.deepEqual(sum.waitForTimeout, { "test/old.test.ts": 2, "test/durable.test.ts": 1 });
	const moved = lint.tally([...lint.scan("test/old.test.ts", wait), ...lint.scan("test/fresh.test.ts", wait)]);
	assert.deepEqual(lint.durableLowered(moved, baseline, extra).rose, ["waitForTimeout in test/fresh.test.ts"]);
	assert.deepEqual(lint.durableLowered(lint.tally(lint.scan("test/old.test.ts", wait)), baseline, extra).rose, []);
});

// A sleep helper hides its timer from the caller: `export const sleep = …` in a fixture counted once, and every call
// in every importing test counted zero (arc-v2-fixture.ts). Each call of a helper now counts where it is called.
const { scanAll } = createRequire(import.meta.url)("../scripts/lint-tests.cjs") as { scanAll: (entries: { file: string; text: string }[]) => { kind: string; at: string }[] };
const sleepSites = (entries: Record<string, string>) => scanAll(Object.entries(entries).map(([file, text]) => ({ file, text }))).filter((site) => site.kind === "sleep").map((site) => site.at.replace(/:\d+$/, ""));
const fixture = "export const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));\nexport async function waitFor(ok: () => boolean) { while (!ok()) await new Promise(r => setTimeout(r, 25)); }\n";

test("a call of a sleep helper imported from a fixture counts at the call", () => {
	assert.deepEqual(sleepSites({
		"test/fx.ts": fixture,
		"test/a.test.ts": 'import { sleep as nap } from "./fx.ts";\nawait nap(10);\nawait nap(20);\n',
		"test/b.test.ts": 'import * as fx from "./fx.ts";\nawait fx.sleep(10);\n',
	}), ["test/fx.ts:1", "test/fx.ts:2", "test/a.test.ts:2", "test/a.test.ts:3", "test/b.test.ts:2"]);
});

test("helpers through re-exports, aliases, wrappers, timers/promises and local declarations count at each call", () => {
	assert.deepEqual(sleepSites({
		"test/fx.ts": fixture,
		"test/re.ts": 'export { sleep as delay } from "./fx.ts";\nexport { setTimeout as pause } from "node:timers/promises";\n',
		"test/wrap.ts": 'import { delay } from "./re.ts";\nexport async function hold(ms: number) { await delay(ms); }\nexport const later = delay;\n',
		"test/c.test.ts": 'import { hold, later } from "./wrap.ts";\nimport { pause } from "./re.ts";\nawait hold(1);\nawait later(1);\nawait pause(1);\n',
		"test/d.test.ts": "const nap = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));\nawait nap(1);\nawait nap(2);\n",
	}), ["test/fx.ts:1", "test/fx.ts:2", "test/wrap.ts:2", "test/c.test.ts:3", "test/c.test.ts:4", "test/c.test.ts:5", "test/d.test.ts:1", "test/d.test.ts:2", "test/d.test.ts:3"]);
});

test("timers/promises through a namespace or default import, and element-access calls, count", () => {
	const sites = (text: string) => scanAll([{ file: "test/t.test.ts", text }]).map((site) => `${site.kind}@${site.at.replace(/^[^:]+:/, "").replace(/:\d+$/, "")}`);
	assert.deepEqual(sites([
		'import * as t from "node:timers/promises";',
		'import timers from "timers/promises";',
		"await t.setTimeout(5);",
		'await t["setTimeout"](5);',
		"await timers.setTimeout(5);",
		"export const nap = (ms: number) => t.setTimeout(ms);",
		"await nap(1);",
		'declare const page: { waitForTimeout(ms: number): Promise<void> };',
		'await page["waitForTimeout"](5);',
		"await page[`waitForTimeout`](5);",
		"await t.setImmediate();",
		'await page["waitForSelector"]("x");',
		"",
	].join("\n")), ["sleep@3", "sleep@4", "sleep@5", "sleep@6", "sleep@7", "waitForTimeout@9", "waitForTimeout@10"]);
});

test("a polling helper and an unrelated import do not count at the call", () => {
	assert.deepEqual(sleepSites({
		"test/fx.ts": fixture,
		"test/e.test.ts": 'import { waitFor } from "./fx.ts";\nimport { sleep } from "./elsewhere.ts";\nawait waitFor(() => true);\nawait sleep(1);\n',
	}), ["test/fx.ts:1", "test/fx.ts:2"]);
});

// The packages' tests run under the same ratchet with their own baseline (packages/lint-baseline.json). `--lower` and
// `--record` rewrite only the scope's own file.
type Scope = { name: string; base: string; files: string[]; baseline: string; kinds?: string[] };
const { packageSources, runScope } = createRequire(import.meta.url)("../scripts/lint-tests.cjs") as {
	packageSources: (repo: string) => string[];
	runScope: (scope: Scope, mode?: "check" | "lower" | "record") => { ok: boolean; out: string[]; err: string[] };
};
function tempRepo(files: Record<string, string>) {
	const repo = mkdtempSync(join(tmpdir(), "lint-tests-"));
	for (const [file, text] of Object.entries(files)) { mkdirSync(dirname(join(repo, file)), { recursive: true }); writeFileSync(join(repo, file), text); }
	return repo;
}
const PLANT = "await new Promise((r) => setTimeout(r, 5));\n";

test("the packages scope takes test, sim, composition and integration sources and root test files, never src, node_modules or a submodule", () => {
	const repo = tempRepo({
		".gitmodules": '[submodule "x"]\n\tpath = packages/sub\n\turl = ../sub\n',
		"packages/a/test/one.test.mjs": "", "packages/a/test/helpers/h.mjs": "", "packages/a/sim/s.mjs": "", "packages/a/composition/c.mjs": "",
		"packages/a/integration/i.test.ts": "", "packages/a/root.test.mjs": "", "packages/a/src/index.mjs": "", "packages/a/test/node_modules/m/x.js": "",
		"packages/a/test/README.md": "", "packages/sub/test/x.test.mjs": "",
	});
	try {
		assert.deepEqual(packageSources(repo), ["packages/a/composition/c.mjs", "packages/a/integration/i.test.ts", "packages/a/root.test.mjs", "packages/a/sim/s.mjs", "packages/a/test/helpers/h.mjs", "packages/a/test/one.test.mjs"]);
	} finally { rmSync(repo, { recursive: true, force: true }); }
});

test("a fixed wait planted in a package test fails its scope; --lower refuses it, and lowers after its removal", () => {
	const repo = tempRepo({ "packages/a/test/one.test.mjs": PLANT, "packages/lint-baseline.json": JSON.stringify({ waitForTimeout: {}, sleep: { "packages/a/test/one.test.mjs": 1 } }) });
	const scope = () => ({ name: "packages", base: repo, files: packageSources(repo), baseline: join(repo, "packages/lint-baseline.json"), kinds: ["waitForTimeout", "sleep"] });
	try {
		assert.equal(runScope(scope()).ok, true);
		writeFileSync(join(repo, "packages/a/test/two.test.mjs"), PLANT);
		const planted = runScope(scope());
		assert.equal(planted.ok, false);
		assert.match(planted.err.join("\n"), /packages\/a\/test\/two\.test\.mjs 1\/0[^]*\n {2}packages\/a\/test\/two\.test\.mjs:1:7/);
		assert.equal(runScope(scope(), "lower").ok, false);
		assert.equal(readFileSync(join(repo, "packages/lint-baseline.json"), "utf8").includes("two"), false, "a refused --lower leaves the baseline");
		rmSync(join(repo, "packages/a/test/two.test.mjs"));
		writeFileSync(join(repo, "packages/a/test/one.test.mjs"), "export {};\n");
		assert.match(runScope(scope(), "lower").out.join(), /baseline lowered: sleep 1 -> 0/);
		assert.deepEqual(JSON.parse(readFileSync(join(repo, "packages/lint-baseline.json"), "utf8")), { waitForTimeout: {}, sleep: {} });
	} finally { rmSync(repo, { recursive: true, force: true }); }
});

test("--record writes the counts a rule change raises, and names each raised file", () => {
	const repo = tempRepo({ "test/a.test.ts": PLANT });
	try {
		const result = runScope({ name: "t", base: repo, files: ["test/a.test.ts"], baseline: join(repo, "base.json") }, "record");
		assert.match(result.out.join(), /raised: sleep test\/a\.test\.ts 0 -> 1/);
		assert.deepEqual(JSON.parse(readFileSync(join(repo, "base.json"), "utf8")).sleep, { "test/a.test.ts": 1 });
	} finally { rmSync(repo, { recursive: true, force: true }); }
});
