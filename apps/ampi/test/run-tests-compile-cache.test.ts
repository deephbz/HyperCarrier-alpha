import "./bound.ts";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { tempHome } from "./helpers.ts";

// The runner gives its file processes one shared Node compile cache (scripts/run-tests.cjs). A cache that served the
// compiled code of an older source would let a test pass against code that no longer exists. Failure: an edit that
// keeps the file's size and time runs the old module, or the runner's files never share a cache and every file
// process compiles from scratch.

const runner = join(import.meta.dirname, "..", "scripts", "run-tests.cjs");
/** Every file below `dir`. */
const files = (dir: string): string[] => (existsSync(dir) ? readdirSync(dir, { recursive: true, encoding: "utf8" }).filter((f) => statSync(join(dir, f)).isFile()) : []);

test("test runner: file processes share one compile cache, and an edit that keeps size and time runs the new code", (t) => {
	const dir = tempHome();
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const tmp = join(dir, "tmp"), off = join(dir, "off");
	mkdirSync(tmp);
	mkdirSync(off);
	const mod = join(dir, "mod.ts");
	writeFileSync(mod, 'export const value: string = "AAAA";\n');
	// Two files load the module, so the second file process can read what the first wrote.
	const tests = ["one", "two"].map((name) => {
		const file = join(dir, `${name}.test.ts`);
		writeFileSync(file, `import { test } from "node:test";\nimport { value } from "./mod.ts";\ntest("${name}", () => { console.log("VALUE " + value); });\n`);
		return file;
	});
	const env: NodeJS.ProcessEnv = { ...process.env, HOME: dir, AMPI_PREFLIGHT_DONE: "1", AMPI_TEST_CONCURRENCY: "1" };
	delete env.NODE_COMPILE_CACHE;
	delete env.NODE_DISABLE_COMPILE_CACHE;
	const run = (tmpdir: string, extra: Record<string, string> = {}) => {
		const result = spawnSync(process.execPath, [runner, ...tests], { encoding: "utf8", timeout: 60_000, env: { ...env, TMPDIR: tmpdir, ...extra } });
		const out = result.stdout + result.stderr;
		assert.equal(result.status, 0, out);
		return [...out.matchAll(/^VALUE (\w+)$/gm)].map((match) => match[1]);
	};

	assert.deepEqual(run(tmp), ["AAAA", "AAAA"]);
	const cache = join(tmp, "ampi-test-compile-cache");
	const entries = files(cache);
	assert.ok(entries.length > 0, "the runner's files wrote their compiled modules to the runner's compile cache");
	// A branch switch can keep a file's size and time; only its content changed.
	const { atime, mtime } = statSync(mod);
	writeFileSync(mod, 'export const value: string = "BBBB";\n');
	utimesSync(mod, atime, mtime);
	assert.deepEqual(run(tmp), ["BBBB", "BBBB"], "the edited module runs its new code, not its cached compile");
	assert.deepEqual(run(off, { NODE_DISABLE_COMPILE_CACHE: "1" }), ["BBBB", "BBBB"]);
	assert.deepEqual(files(join(off, "ampi-test-compile-cache")), [], "NODE_DISABLE_COMPILE_CACHE=1 turns the cache off");
});
