import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { acquireRunLock } from "../scripts/perf/lock.mjs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { test } from "node:test";
import { Worker } from "node:worker_threads";
import "./bound.ts";

const runner = join(import.meta.dirname, "..", "scripts", "run-tests.cjs");
const scripts = join(import.meta.dirname, "..", "scripts");

// Use the real runner with a one-file disposable lane; no full suite or live cache is needed.
for (const mode of ["queued", "inherited", "focused", "SIGTERM", "SIGINT", "SIGHUP", "timeout", "invalid", "negative", "empty", "infinite"]) {
	test(`gate lock: test lane ${mode}`, async (t) => {
		const home = mkdtempSync(join(tmpdir(), "ampi-gate-lock-")), tmp = join(home, "tmp");
		mkdirSync(tmp);
		// The repository layout: the runner loads its lanes through scripts/lib/line-fragments.cjs.
		const app = join(home, "apps", "ampi"), perf = join(home, "perf"), lock = join(perf, "gate.lock");
		mkdirSync(join(app, "scripts", "perf"), { recursive: true });
		mkdirSync(join(app, "test"));
		// Copy the local import graph of the runner, including lazy lane-lock imports.
		// A new helper must not depend on a second hand-written file list here.
		const root = join(scripts, "..", "..", ".."), copied = new Set<string>();
		const copy = (file: string) => {
			if (copied.has(file)) return;
			copied.add(file);
			const target = join(home, relative(root, file));
			mkdirSync(dirname(target), { recursive: true }); cpSync(file, target);
			const source = readFileSync(file, "utf8");
			for (const match of source.matchAll(/(?:require(?:\.resolve)?\(|import\(|from\s+|import\s+)["'](\.\.?\/[^"']+)["']/g)) copy(resolve(dirname(file), match[1]!));
		};
		copy(resolve(runner));
		writeFileSync(join(app, "test-lanes.json"), JSON.stringify({ fast: ["ok.test.cjs"] }));
		writeFileSync(join(app, "test", "ok.test.cjs"), 'require("node:test")("runs", () => {});');
		const invalid = ["invalid", "negative", "empty", "infinite"].includes(mode);
		const timeout = mode === "timeout";
		const release = await acquireRunLock("synthetic holder", { lock });
		const child = spawn(process.execPath, [join(app, "scripts", "run-tests.cjs"), "fast", ...(mode === "focused" ? ["ok.test.cjs"] : [])], {
			env: { ...process.env, HOME: home, TMPDIR: tmp, NODE_DISABLE_COMPILE_CACHE: "1", AMPI_PERF_HOME: perf, AMPI_GATE_SLOTS: "1", AMPI_PREFLIGHT_DONE: "1", AMPI_GATE_LOCK_HELD: mode === "inherited" ? "1" : "", AMPI_GATE_LOCK_TIMEOUT_MIN: timeout ? "0.01" : invalid ? ({ invalid: "oops", negative: "-1", empty: "", infinite: "Infinity" }[mode]) : "0", AMPI_TEST_FILE_TIMEOUT_MS: "10000" },
			stdio: ["ignore", "pipe", "pipe"],
		});
		const exit = once(child, "close");
		let output = "";
		child.stdout.on("data", (data) => { output += data; });
		child.stderr.on("data", (data) => { output += data; });
		t.after(async () => {
			if (child.exitCode === null && child.signalCode === null) { child.kill("SIGKILL"); await exit; }
			release();
			rmSync(home, { recursive: true, force: true });
		});
		if (mode === "queued" || mode.startsWith("SIG")) {
			const deadline = Date.now() + 15000;
			// The queue entry can appear before the child's queue line reaches this pipe, so wait for both.
			while (!existsSync(`${lock}.wait`) || !readdirSync(`${lock}.wait`).length || !/gate lock held by/.test(output)) {
				assert.ok(Date.now() < deadline && child.exitCode === null, output);
				await new Promise((resolve) => setTimeout(resolve, 20));
			}
			assert.match(output, /gate lock held by synthetic holder/);
			assert.match(output, /focused file runs \(npm test -- <file>\) do not queue/);
			assert.doesNotMatch(output, /▸ pass/);
			if (mode.startsWith("SIG")) child.kill(mode as NodeJS.Signals);
			else release();
		}
		const [code] = await exit;
		assert.deepEqual(readdirSync(tmp), [], `${mode}: runner left temporary entries`);
		if (timeout || invalid) {
			assert.notEqual(code, 0, output);
			assert.doesNotMatch(output, /▸ pass/);
			assert.deepEqual(existsSync(`${lock}.wait`) ? readdirSync(`${lock}.wait`) : [], []);
			if (timeout) {
				const lines = output.split("\n").filter((line) => line.startsWith("gate lock: timeout"));
				assert.equal(lines.length, 1, output);
				assert.ok(lines[0].includes("holder pid " + process.pid + "; command: "), lines[0]);
				const command = execFileSync("ps", ["-o", "command=", "-p", String(process.pid)], { encoding: "utf8" }).trim().replace(/\s+/g, " ");
				assert.ok(lines[0].includes("command: " + command + ";"), lines[0]);
				assert.match(lines[0], /lock age: \d+\.\d s; recovery: read .*gate\.lock\/owner\.json, then remove the gate\.lock directory if the holder is dead or pid 0/);
			} else assert.match(output, /usage error: AMPI_GATE_LOCK_TIMEOUT_MIN must be a finite non-negative number/);
		} else if (mode.startsWith("SIG")) {
			assert.notEqual(code, 0);
			assert.deepEqual(readdirSync(`${lock}.wait`), []);
		} else {
			assert.equal(code, 0, output);
			assert.match(output, /▸ pass ok.test.cjs/);
		}
		if (mode === "queued") {
			assert.match(output, /gate lock: waited/);
			assert.equal(existsSync(lock), false, "the runner releases its lock on exit");
		} else {
			assert.equal(JSON.parse(readFileSync(join(lock, "owner.json"), "utf8")).pid, process.pid);
			if (!mode.startsWith("SIG") && !timeout && !invalid) assert.doesNotMatch(output, /gate lock/);
		}
	});
}

// At load 232 Node startup plus the 2.5 s slow test passed a 4 s file bound; 10 s leaves the margin.
// A ci-builder probe run hung for 3 h: `--test-timeout` fails the test body, but an open handle keeps the file alive.
test("test runner: a file that never ends fails within its timeout, and the runner exits naming it", (t) => {
	const dir = mkdtempSync(join(tmpdir(), "ampi-run-tests-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const file = (name: string, body: string) => { writeFileSync(join(dir, name), `import { test } from "node:test";\n${body}\n`); return join(dir, name); };
	const files = [
		file("body.test.ts", 'test("never ends", () => new Promise(() => { setInterval(() => {}, 1000); }));'),
		file("handle.test.ts", 'test("passes but leaves a handle", () => { setInterval(() => {}, 1000); });'),
		file("slow.test.ts", 'test("outlives its bound", () => new Promise((done) => setTimeout(done, 2500)));'),
		file("ok.test.ts", 'test("passes", () => {});'),
	];
	const started = Date.now();
	const run = spawnSync(process.execPath, [runner, ...files], {
		encoding: "utf8", timeout: 60_000,
		env: { ...process.env, HOME: dir, AMPI_PREFLIGHT_DONE: "1", AMPI_TEST_TIMEOUT_MS: "1000", AMPI_TEST_FILE_TIMEOUT_MS: "10000" },
	});
	const out = run.stdout + run.stderr, elapsed = Date.now() - started;
	assert.equal(run.signal, null, `runner hung ${elapsed} ms:\n${out}`);
	assert.equal(run.status, 1, out);
	assert.ok(elapsed < 40_000, `runner took ${elapsed} ms`);
	assert.match(out, /✖ never ends/, out);
	for (const name of ["body.test.ts", "handle.test.ts"]) assert.match(out, new RegExp(`TIMEOUT \\S*${name.replace(".", "\\.")}: still running after 10 s`), out);
	// A test over its bound in a file that still exits is a test timeout, reported apart from other failures.
	assert.match(out, /failed files: .*slow\.test\.ts \(1 test timeout at load \d+\/\d+\/\d+\)/, out);
	assert.match(out, /files 4 · timed out 2 · tests 2 · pass 1 · fail 0 · cancelled 1 · skipped 0 · todo 0 · test timeouts [12] /, out);
	assert.doesNotMatch(out, /TIMEOUT ok\.test\.ts/, out);
});

// A bare `node --test --test-name-pattern=… <file>` run bypasses the runner; one hung for 68 min.
test("test bound: a bare node --test run of a file that never ends exits within the file bound and names it", (t) => {
	const dir = mkdtempSync(join(tmpdir(), "ampi-bound-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const file = join(dir, "hang.test.ts");
	writeFileSync(file, `import { test } from "node:test";\nimport ${JSON.stringify(join(import.meta.dirname, "bound.ts"))};\ntest("slash commands never end", () => new Promise(() => { setInterval(() => {}, 1000); }));\n`);
	// Inside a test, node:test's context makes a nested `node --test` skip its files.
	const { NODE_TEST_CONTEXT: _, ...env } = process.env;
	const started = Date.now();
	const run = spawnSync(process.execPath, ["--test", "--test-name-pattern=slash commands", file], {
		encoding: "utf8", timeout: 60_000, env: { ...env, AMPI_TEST_FILE_TIMEOUT_MS: "3000" },
	});
	const out = run.stdout + run.stderr, elapsed = Date.now() - started;
	assert.equal(run.signal, null, `bare run hung ${elapsed} ms:\n${out}`);
	assert.notEqual(run.status, 0, out);
	assert.ok(elapsed < 30_000, `bare run took ${elapsed} ms`);
	assert.match(out, /TIMEOUT \S*hang\.test\.ts: still running after 3 s\. .*Open: .*Timeout/, out);
});

// Bun caches os.homedir() at start (2026-10-29: a Bun run wrote the operator's ~/.pi). A worker thread is the same case
// under Node: its HOME stays in its own process.env copy and never reaches os.homedir().
test("test isolation: a process whose os.homedir() does not follow the fresh HOME stops before any test code runs", async () => {
	const worker = new Worker(new URL("./isolate.ts", import.meta.url));
	const error = await new Promise<unknown>((resolve) => { worker.once("error", resolve); worker.once("exit", () => resolve(undefined)); });
	assert.match(String(error), /HOME isolation failed: os\.homedir\(\) is .* No test code ran\./);
});

// A caller's provider key signed a test in (2026-10-31: ANTHROPIC_API_KEY on an Amp orb failed accounts.test).
test("test isolation: a test process and its children see no provider credential that the caller set", () => {
	const caller = ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_OAUTH_TOKEN", "OPENAI_API_KEY", "FUTURECO_API_KEY", "AWS_SECRET_ACCESS_KEY", "AWS_PROFILE", "AZURE_OPENAI_BASE_URL", "GOOGLE_APPLICATION_CREDENTIALS", "GOOGLE_CLOUD_PROJECT", "HF_TOKEN", "COPILOT_GITHUB_TOKEN"];
	const { NODE_TEST_CONTEXT: _, ...env } = process.env;
	const run = spawnSync(process.execPath, ["--import", join(import.meta.dirname, "isolate.ts"), "-e", "console.log(JSON.stringify(Object.keys(process.env)))"], {
		encoding: "utf8", timeout: 30_000, env: { ...env, ...Object.fromEntries(caller.map((name) => [name, "fake"])), AMPI_TEST_UNRELATED: "kept" },
	});
	assert.equal(run.status, 0, run.stderr);
	const seen: string[] = JSON.parse(run.stdout);
	assert.deepEqual(caller.filter((name) => seen.includes(name)), []);
	assert.ok(seen.includes("AMPI_TEST_UNRELATED"), "an unrelated variable stays");
});

// A detached maintenance run changes .git/objects after a commit returns; a test that then copies the repository fails.
test("test isolation: a writing Git command in a test process starts no background maintenance", (t) => {
	const repo = mkdtempSync(join(tmpdir(), "ampi-quiet-git-"));
	t.after(() => rmSync(repo, { recursive: true, force: true }));
	const trace = join(repo, "trace.log");
	const git = (...args: string[]) => execFileSync("git", ["-C", join(repo, "r"), "-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { env: { ...process.env, GIT_TRACE: trace } });
	execFileSync("git", ["init", "-q", join(repo, "r")]);
	writeFileSync(join(repo, "r", "a"), "a\n");
	git("add", "a");
	git("commit", "-qm", "a");
	assert.doesNotMatch(readFileSync(trace, "utf8"), /run_command: .*\b(maintenance run|gc --auto)/);
});

// Hosted CI runs one shard per job; a file missing from every shard would never run there.
test("test runner: the shards of a lane are disjoint and together list every file of the lane once", () => {
	const list = (...args: string[]) => {
		const run = spawnSync(process.execPath, [runner, "--list", ...args], { encoding: "utf8", timeout: 30_000 });
		assert.equal(run.status, 0, run.stdout + run.stderr);
		return run.stdout.split("\n").filter(Boolean);
	};
	for (const lane of ["fast", "full"]) {
		const all = list(lane);
		assert.ok(all.length > 0, lane);
		for (const count of [1, 4, 7]) {
			const shards = Array.from({ length: count }, (_, i) => list(lane, `--shard=${i + 1}/${count}`));
			const union = shards.flat();
			assert.equal(new Set(union).size, union.length, `${lane} ${count}: a file is in two shards`);
			assert.deepEqual([...union].sort(), [...all].sort(), `${lane} ${count}`);
		}
	}
	// The macOS job runs only --engine-cases; a WebKit case outside that set would run on no host.
	const all = list("full"), engine = list("full", "--engine-cases");
	assert.ok(engine.length > 0 && engine.every((file) => all.includes(file)), engine.join(" "));
	const withCases = all.filter((file) => /\bengineSkip\(\w/.test(readFileSync(join(import.meta.dirname, file), "utf8")));
	assert.deepEqual(withCases.filter((file) => !engine.includes(file)), []);
	const bad = spawnSync(process.execPath, [runner, "--list", "--shard=3/2"], { encoding: "utf8", timeout: 30_000 });
	assert.equal(bad.status, 2, bad.stdout + bad.stderr);
});

// An agent's inner loop runs only the tests its change can break (scripts/test-graph.cjs). A synthetic tree pins each
// rule: a leaf selects its importer, a core module every dependent, a spawned script the file that names it.
test("affected selection: a changed leaf selects its tests and a changed core module selects every dependent", (t) => {
	const repo = mkdtempSync(join(tmpdir(), "ampi-affected-")), ampi = join(repo, "apps", "ampi");
	t.after(() => rmSync(repo, { recursive: true, force: true }));
	const put = (path: string, text: string) => { mkdirSync(dirname(join(ampi, path)), { recursive: true }); writeFileSync(join(ampi, path), text); return join(ampi, path); };
	writeFileSync(join(repo, "package.json"), JSON.stringify({ workspaces: ["apps/*", "packages/*"] }));
	mkdirSync(join(repo, "packages", "lib", "src"), { recursive: true });
	writeFileSync(join(repo, "packages", "lib", "package.json"), JSON.stringify({ name: "@x/lib", exports: { "./core": { import: "./src/core.mjs" } } }));
	const pkg = join(repo, "packages", "lib", "src", "core.mjs");
	writeFileSync(pkg, "export const lib = 1;\n");
	put("package.json", "{}");
	const core = put("src/core.ts", 'import { lib } from "@x/lib/core";\nexport const core = lib;\n');
	const mid = put("src/mid.ts", 'import { core } from "./core.ts";\nexport const mid = core;\n');
	const leaf = put("src/leaf.ts", 'import { core } from "./core.ts";\nexport const leaf = core;\n');
	const lone = put("src/lone.ts", "export const lone = 1;\n");
	const script = put("scripts/worker.cjs", "process.exit(0);\n");
	const view = put("web/src/view.tsx", "export const view = 1;\n");
	const helper = put("test/helper.ts", 'export * from "../src/core.ts";\n');
	const a = put("test/a.test.ts", 'import "../src/leaf.ts";\n');
	const b = put("test/b.test.ts", 'import "../src/mid.ts";\n');
	const c = put("test/c.test.ts", 'import "./helper.ts";\n');
	const d = put("test/d.test.ts", 'const script = new URL("../scripts/" + "worker.cjs", import.meta.url);\n');
	const e = put("test/e.test.ts", 'import "./a.test.ts";\n');
	const files = [a, b, c, d, e];
	const { affected } = createRequire(import.meta.url)(join(scripts, "test-graph.cjs"));
	const select = (changed: string, deleted = false) => {
		const result = affected([{ path: changed, deleted }], files, { ampiRoot: ampi, repoRoot: repo, browserFiles: [d] });
		return result.all ? "all" : result.files.map((file: string) => relative(join(ampi, "test"), file));
	};
	assert.deepEqual(select(leaf), ["a.test.ts", "e.test.ts"], "a leaf selects its importer and the file that imports that test");
	assert.deepEqual(select(core), ["a.test.ts", "b.test.ts", "c.test.ts", "e.test.ts"], "a core module selects every dependent");
	assert.deepEqual(select(pkg), ["a.test.ts", "b.test.ts", "c.test.ts", "e.test.ts"], "a workspace package's source counts as imported");
	assert.deepEqual(select(helper), ["c.test.ts"]);
	assert.deepEqual(select(b), ["b.test.ts"], "a changed test selects itself");
	assert.deepEqual(select(script), ["d.test.ts"], "a script that a test names, not imports");
	assert.deepEqual(select(view), ["d.test.ts"], "a web change selects the browser files");
	assert.deepEqual(select(join(ampi, "docs.md")), []);
	assert.deepEqual(select(join(repo, "packages", "other", "x.ts")), [], "a file outside AmPi that no test loads");
	assert.equal(select(lone), "all", "a source file no test reaches is run by a computed path: keep the lane");
	assert.equal(select(join(repo, "package.json")), "all", "the repository root reaches every install");
	assert.equal(select(join(ampi, "package.json")), "all", "an AmPi config the graph cannot place");
	assert.equal(select(mid, true), "all", "a deleted source file hides its importers");
	// The command line: a revision git does not know stops the run, not a silently empty selection.
	const bad = spawnSync(process.execPath, [runner, "--list", "--affected=no-such-revision-xyz"], { encoding: "utf8", timeout: 30_000 });
	assert.equal(bad.status, 2, bad.stdout + bad.stderr);
	assert.match(bad.stderr, /--affected=no-such-revision-xyz: git diff failed/);
});

// The smoke lane is the fast files that were quick here before; the timing cache is the owner's home, so a fresh HOME
// with its own cache pins it. A probe run selects Chromium unless the caller chose, and drops cached times of files
// that no longer exist (npm run eta once summed 174 of them).
test("test runner: smoke lists quick fast files, a probe run selects Chromium, and absent files leave the timing cache", (t) => {
	const home = mkdtempSync(join(tmpdir(), "ampi-smoke-"));
	t.after(() => rmSync(home, { recursive: true, force: true }));
	const fast = execFileSync(process.execPath, [runner, "--list", "fast"], { encoding: "utf8" }).split("\n").filter(Boolean);
	const [quick, slow] = fast;
	const cache = join(home, ".cache", "ampi-test", "times.json");
	mkdirSync(dirname(cache), { recursive: true });
	const probe = join(home, "engine.test.ts");
	writeFileSync(probe, 'import { test } from "node:test";\ntest("engine", () => { console.log("ENGINES=" + process.env.AMPI_TEST_ENGINES); });\n');
	writeFileSync(cache, JSON.stringify({ ...Object.fromEntries(fast.map((file) => [file, 100])), [slow]: 60_000, "gone.test.ts": 5000 }));
	const { AMPI_TEST_ENGINES: _engines, ...inherited } = process.env;
	const env = { ...inherited, HOME: home, AMPI_PREFLIGHT_DONE: "1" };
	const smoke = execFileSync(process.execPath, [runner, "--list", "smoke"], { encoding: "utf8", env }).split("\n").filter(Boolean);
	assert.ok(smoke.includes(quick) && !smoke.includes(slow), smoke.join(" "));
	assert.ok(smoke.every((file) => fast.includes(file)), "smoke is part of fast");
	const run = spawnSync(process.execPath, [runner, probe], { encoding: "utf8", timeout: 60_000, env });
	assert.equal(run.status, 0, run.stdout + run.stderr);
	assert.match(run.stdout, /^engines: chromium \(probe run default/m);
	assert.match(run.stdout, /ENGINES=chromium/);
	const times = JSON.parse(readFileSync(cache, "utf8"));
	assert.equal(times["gone.test.ts"], undefined, "an absent file's time is pruned");
	assert.equal(times[slow], 60_000, "a lane file's time stays");
	assert.ok(times[probe] > 0, "the probe file's own time is recorded");
	const chosen = spawnSync(process.execPath, [runner, probe], { encoding: "utf8", timeout: 60_000, env: { ...env, AMPI_TEST_ENGINES: "chromium,webkit" } });
	assert.match(chosen.stdout, /ENGINES=chromium,webkit/, chosen.stdout + chosen.stderr);
	assert.doesNotMatch(chosen.stdout, /^engines: /m);
});

// 2026-12-09, Alpha run 48232075914: the macOS WebKit job ran 16 engine-less Chromium cases of thread-scroll-hold.test.ts
// on the runner's Chrome, and the file passed its 180 s bound. A deselected engine refuses to launch, at the call.
test("engine selection: launching an engine the run does not select throws the case's missing declaration", () => {
	const probe = `const { chromium, webkit } = await import("playwright"); await import(${JSON.stringify(join(import.meta.dirname, "engines.ts"))});
		for (const type of [chromium, webkit]) for (const launch of ["launch", "launchPersistentContext", "launchServer"]) {
			// A selected engine keeps Playwright's own method; calling it would start a browser.
			if (type[launch] === Object.getPrototypeOf(type)[launch]) { console.log(type.name() + " " + launch + ": Playwright's"); continue; }
			let thrown; try { type[launch](); } catch (error) { thrown = error.message; }
			console.log(type.name() + " " + launch + ": " + (thrown ?? "returned"));
		}`;
	const run = (engines: string) => spawnSync(process.execPath, ["--input-type=module", "-e", probe], { cwd: import.meta.dirname, encoding: "utf8", timeout: 30_000, env: { ...process.env, AMPI_TEST_ENGINES: engines } });
	const webkitOnly = run("webkit");
	assert.equal(webkitOnly.status, 0, webkitOnly.stderr);
	const refusal = 'AMPI_TEST_ENGINES=webkit does not select chromium, and this case launched it. A case that opens chromium declares { skip: engineSkip("chromium") } (test/engines.ts).';
	assert.deepEqual(webkitOnly.stdout.trim().split("\n"), [
		`chromium launch: ${refusal}`, `chromium launchPersistentContext: ${refusal}`, `chromium launchServer: ${refusal}`,
		"webkit launch: Playwright's", "webkit launchPersistentContext: Playwright's", "webkit launchServer: Playwright's",
	]);
	const chromiumOnly = run("chromium");
	assert.match(chromiumOnly.stdout, /^webkit launch: AMPI_TEST_ENGINES=chromium does not select webkit/m, chromiumOnly.stderr);
});

// 2026-10-31, gate at load 16: `--list` exited before a 4 KiB pipe drained, and the shard check saw a short list.
test("script output: a script that writes more than its pipe holds and calls process.exit loses no byte to a slow reader", () => {
	const child = `require(${JSON.stringify(join(scripts, "stdio-sync.cjs"))}); process.stdout.write("x".repeat(1 << 20)); process.exit(0);`;
	const run = spawnSync("sh", ["-c", 'node -e "$0" | { sleep 1; wc -c; }', child], { encoding: "utf8", timeout: 30_000 });
	assert.equal(run.status, 0, run.stderr);
	assert.equal(Number(run.stdout.trim()), 1 << 20, run.stderr);
});

test("script output: every script that calls process.exit loads stdio-sync.cjs before its first import", () => {
	const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? walk(join(dir, e.name)) : /\.(c|m)?[jt]s$/.test(e.name) ? [join(dir, e.name)] : []);
	// demo/cos.ts calls process.exit only inside the source of the stub scripts it writes.
	const bad = walk(scripts).filter((file) => !file.endsWith(join("demo", "cos.ts"))).filter((file) => {
		const text = readFileSync(file, "utf8");
		if (!/process\.exit\(/.test(text)) return false;
		const first = text.split("\n").find((line) => /^(import |const .*require\(|require\()/.test(line)) ?? "";
		return !/^(import |require\()["'](\.\.?\/)+stdio-sync\.cjs["']\)?;$/.test(first);
	}).map((file) => file.slice(scripts.length + 1));
	assert.deepEqual(bad, []);
});
