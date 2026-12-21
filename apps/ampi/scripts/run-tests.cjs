#!/usr/bin/env node
// Runs AmPi test files, one `node --test` process per file, in a bounded pool.
//
//   node scripts/run-tests.cjs [fast|full|exhaustiveOnly]   a lane from test-lanes.json (default fast)
//   node scripts/run-tests.cjs smoke                        the fast files that took under AMPI_SMOKE_MS (default
//                 3000) in earlier runs here (~/.cache/ampi-test/times.json); a file without a time counts by its
//                 cost hint, and one without either is in. A quick broad check, never the gate.
//   node scripts/run-tests.cjs <file>...                    probe files; npm test -- <file> does the same
//   --shard=k/N   run the k-th of N disjoint parts of those files (hosted CI runs one part per job)
//   --list        print the files the run would start, one per line, and exit
//   --engine-cases  keep only the files with browser-engine cases: files that import test/engines.ts, directly or
//                 through a local helper (the macOS job runs these with AMPI_TEST_ENGINES=webkit)
//   --affected[=<rev>]  keep only the lane files that the changes since <rev> (default HEAD), committed or not,
//                 can break: by the static import graph of scripts/test-graph.cjs. A change the graph cannot place
//                 (a config or lockfile, a deleted source file) keeps the whole lane and says why.
//
// A probe run (named files, smoke or --affected) selects Chromium when AMPI_TEST_ENGINES is unset: the inner loop
// skips WebKit, which a lane run and the final-commit WebKit run keep (root AGENTS.md, "Speed rules").
//
// Every shard computes the same partition: the files sorted by their cost hint (`costs` in test-lanes.json: rounded seconds
// of the file in a hosted Linux CI shard; a file under 2 s has none and counts 1 s), each placed on the part with the least
// hinted cost so far.
// The N parts together run every file once. Hints only balance the parts; correctness never depends on them.
//
// Every run has two bounds, so no test run can hang (a probe run once hung for 3 h):
//   AMPI_TEST_TIMEOUT_MS       per test, passed to --test-timeout (default 60000)
//   AMPI_TEST_FILE_TIMEOUT_MS  per file (default 3 x the test bound). `--test-timeout` fails the test body, but an
//                              open handle keeps the file alive, so the runner ends the file's process group.
// AMPI_TEST_CONCURRENCY sets the pool size (default 8). AMPI_TEST_START_CONCURRENCY starts the pool smaller, and
// SIGUSR2 raises it to the full size: the gate holds the lane at 2 while the browser journeys run. The longest files start first, from the wall times of
// earlier runs in ~/.cache/ampi-test/times.json. Each file's output prints in one block when the file ends;
// AMPI_TEST_QUIET=1 prints a passing file as its one status line. Failures stay visible: there are no retries.
// Timeouts are their own class in the totals, beside the load average, because load is their usual cause.
require("./stdio-sync.cjs");
const { execFile, spawn, spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const root = path.resolve(__dirname, "..");
const testDir = path.join(root, "test");
const LANES = new Set(["fast", "full", "exhaustiveOnly", "smoke"]);
const fail = (message) => { console.error(message); process.exit(2); };
const positive = (name, fallback) => {
	const value = Number(process.env[name] ?? fallback);
	if (!Number.isSafeInteger(value) || value < 1) fail(`Invalid ${name}: ${process.env[name]}`);
	return value;
};
const concurrency = positive("AMPI_TEST_CONCURRENCY", Math.min(8, Math.max(1, os.availableParallelism())));
const testTimeout = positive("AMPI_TEST_TIMEOUT_MS", 60_000);
const fileTimeout = positive("AMPI_TEST_FILE_TIMEOUT_MS", 3 * testTimeout);
let limit = Math.min(concurrency, positive("AMPI_TEST_START_CONCURRENCY", concurrency)), pooling = false;
// Installed before any work: SIGUSR2's default action ends the process.
process.on("SIGUSR2", () => { limit = concurrency; if (pooling) pump(); });
const quiet = process.env.AMPI_TEST_QUIET === "1";
const load = () => os.loadavg().map((n) => n.toFixed(0)).join("/");

const options = process.argv.slice(2).filter((arg) => arg.startsWith("--"));
let shard, list = false, engineCases = false, affectedBase;
for (const option of options) {
	const match = /^--shard=([1-9]\d*)\/([1-9]\d*)$/.exec(option);
	if (match && Number(match[1]) <= Number(match[2])) shard = { index: Number(match[1]), count: Number(match[2]) };
	else if (option === "--list") list = true;
	else if (option === "--engine-cases") engineCases = true;
	else if (option === "--affected") affectedBase = "HEAD";
	else if (option.startsWith("--affected=") && option.length > 11) affectedBase = option.slice(11);
	else fail(`Unknown option: ${option} (options: --shard=k/N with 1 <= k <= N, --list, --engine-cases, --affected[=<rev>])`);
}
// `npm test -- <file>` arrives as `fast <file>`: files after a lane name replace the lane.
const args = process.argv.slice(2).filter((arg) => !arg.startsWith("--"));
if (args.length > 1 && LANES.has(args[0])) args.shift();
const lane = args.length === 0 ? "fast" : args.length === 1 && LANES.has(args[0]) ? args[0] : undefined;
// test-lanes.json plus its line fragment, when the checkout has one (scripts/lib/line-fragments.cjs).
const manifest = require("../../../scripts/lib/line-fragments.cjs").loadTestLanes(path.join(root, "test-lanes.json")).lanes;
const name = (file) => (file.startsWith(testDir + path.sep) ? path.relative(testDir, file) : file);
const cost = (file) => manifest.costs?.[name(file)] ?? 1;
const timesPath = path.join(os.homedir(), ".cache", "ampi-test", "times.json");
let times = {};
try { times = JSON.parse(fs.readFileSync(timesPath, "utf8")); } catch {}
const smokeMs = positive("AMPI_SMOKE_MS", 3000);
const smokeFile = (file) => (times[file] ?? (manifest.costs?.[file] ?? 0) * 1000) < smokeMs;
let files;
if (lane) {
	files = (lane === "full" ? [...manifest.fast, ...manifest.exhaustiveOnly] : lane === "smoke" ? manifest.fast.filter(smokeFile) : manifest[lane]).map((file) => path.join(testDir, file));
} else {
	files = args.map((arg) => [path.resolve(arg), path.join(testDir, arg)].find((file) => fs.existsSync(file)) ?? fail(`No test file or lane: ${arg} (lanes: ${[...LANES].join(", ")})`));
}
if (engineCases) {
	const imports = (file) => [...fs.readFileSync(file, "utf8").matchAll(/^(?:import|export)\b[^;]*?["'](\.\.?\/[^"']+\.ts)["']/gm)].map((match) => path.resolve(path.dirname(file), match[1]));
	const engines = path.join(testDir, "engines.ts");
	const reaches = (file, seen = new Set()) => !seen.has(file) && (seen.add(file), imports(file).some((next) => next === engines || (fs.existsSync(next) && reaches(next, seen))));
	files = files.filter((file) => reaches(file));
}
if (affectedBase !== undefined) files = affectedFiles(affectedBase, files);

/** The lane files the working tree's changes since `base` can break (scripts/test-graph.cjs). */
function affectedFiles(base, laneFiles) {
	const graph = require("./test-graph.cjs");
	const repo = path.resolve(root, "../..");
	const git = (gitArgs) => spawnSync("git", gitArgs, { cwd: repo, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
	const diff = git(["diff", "--name-status", "--no-renames", base, "--"]);
	if (diff.status !== 0) fail(`--affected=${base}: git diff failed: ${diff.stderr.trim()}`);
	const untracked = git(["ls-files", "--others", "--exclude-standard"]);
	const changes = [
		...diff.stdout.split("\n").filter(Boolean).map((line) => { const [status, file] = line.split("\t"); return { path: path.join(repo, file), deleted: status === "D" }; }),
		...untracked.stdout.split("\n").filter(Boolean).map((file) => ({ path: path.join(repo, file), deleted: false })),
	];
	const g = graph.createGraph({ repoRoot: repo });
	const engines = path.join(testDir, "engines.ts");
	const browserFiles = laneFiles.filter((file) => [...g.closure(file)].some((reached) => reached === engines || g.parse(reached).packages.has("playwright")));
	const result = graph.affected(changes, laneFiles, { ampiRoot: root, repoRoot: repo, browserFiles, graph: g });
	if (result.all) {
		console.error(`affected since ${base}: all ${laneFiles.length} files: ${result.all}`);
		return laneFiles;
	}
	console.error(`affected since ${base}: ${result.files.length} of ${laneFiles.length} files from ${changes.length} changed paths`);
	if (list) for (const file of result.files) console.error(`  ${name(file)}: ${result.reasons.get(file)}`);
	return result.files;
}
if (shard) {
	const parts = Array.from({ length: shard.count }, () => ({ cost: 0, files: [] }));
	const order = [...files].sort((a, b) => cost(b) - cost(a) || name(a).localeCompare(name(b)));
	for (const file of order) {
		const part = parts.reduce((least, next) => (next.cost < least.cost ? next : least));
		part.cost += cost(file);
		part.files.push(file);
	}
	const part = parts[shard.index - 1];
	if (!list) console.log(`shard ${shard.index}/${shard.count}: ${part.files.length} of ${files.length} files, ${part.cost} s of hinted cost`);
	files = part.files;
}
if (list) {
	for (const file of files) console.log(name(file));
	process.exit(0);
}
if (files.length === 0) process.exit(0);
if (process.env.AMPI_PREFLIGHT_DONE !== "1") {
	const preflight = spawnSync(process.execPath, [path.join(__dirname, "test-preflight.cjs")], { cwd: path.resolve(root, "../.."), stdio: "inherit" });
	if (preflight.status !== 0) process.exit(preflight.status ?? 1);
}

// Unknown files first: a new file can be the slowest. A fresh hosted runner has no times; the cost hints order it.
const expected = (file) => times[name(file)] ?? (manifest.costs?.[name(file)] ?? Infinity) * 1000;
const queue = [...files].sort((a, b) => expected(b) - expected(a));

let isolatedHome;
const env = { ...process.env, AMPI_TEST_RUNNER_ID: require("./process-owner.cjs").processIdentity(process.pid) };
if ((!lane || lane === "smoke" || affectedBase !== undefined) && !env.AMPI_TEST_ENGINES?.trim()) {
	env.AMPI_TEST_ENGINES = "chromium";
	console.log("engines: chromium (probe run default; set AMPI_TEST_ENGINES=chromium,webkit for both)");
}
const spawnMark = require.resolve("./test-spawn-mark.mjs");
let scans = 0;
// Playwright's browser cache holds browser binaries only; a WebKit test needs it under the per-file HOME.
env.PLAYWRIGHT_BROWSERS_PATH ??= path.join(os.homedir(), process.platform === "darwin" ? "Library/Caches/ms-playwright" : ".cache/ms-playwright");
// The one thing a test takes from the owner's home: the installed Pi program, the anchor of test/node-prompt-parity.test.ts.
const piVersion = path.join(os.homedir(), ".pi", "agent", "install", "current-version");
if (!env.AMPI_PI_DIST && fs.existsSync(piVersion))
	env.AMPI_PI_DIST = path.join(path.dirname(piVersion), "releases", fs.readFileSync(piVersion, "utf8").trim(), "node_modules", "@earendil-works", "pi-coding-agent", "dist");
// Node's compile cache keeps each loaded module's stripped and compiled code on disk, so the next file process that
// loads the module skips that work (56-72 ms per file process measured). The per-file TMPDIR, Node's default home for
// it, ends with the file, so the runner names one directory under its own temp dir that all files and the processes
// they start share. Node keys the directory by its version, architecture, V8 cache tag and uid, checks each entry
// against a hash of the module's source, and writes an entry to a temporary file before renaming it, so a Node upgrade,
// an edit that keeps file times, and concurrent files never run stale code (test/run-tests-compile-cache.test.ts).
// NODE_DISABLE_COMPILE_CACHE=1 turns it off; NODE_COMPILE_CACHE=<dir> moves it.
if (env.NODE_DISABLE_COMPILE_CACHE !== "1") env.NODE_COMPILE_CACHE ||= path.join(os.tmpdir(), "ampi-test-compile-cache");
// A runner started from inside a test inherits node:test's context, which makes each child skip its files.
delete env.NODE_TEST_CONTEXT;
// Quiet output is this run's choice (the gate sets it); a runner that a test starts prints its files' output.
delete env.AMPI_TEST_QUIET;
// test/bound.ts bounds bare runs; here it fires 5 s after the runner, which also ends the file's child processes.
env.AMPI_TEST_FILE_TIMEOUT_MS = String(fileTimeout + 5000);
const running = new Set();
const killGroup = (child, signal) => { try { process.kill(-child.pid, signal); } catch {} };
// A detached spawn leaves the file's process group, so the group kill misses it: connectOrStart's autostarted
// `ampi node` outlived every full run (OF-27, 73 piled up). AMPI_TEST_FILE_TOKEN is an ownership mark that every
// process of a file inherits. Its value is the file's runner home, which is unique per file; no test reads it as a path.
// A spawn that replaces the whole environment drops the mark, and the scan cannot see that process.
const MARKER = "AMPI_TEST_FILE_TOKEN";
// A zombie or an exiting process has already ended; only a live one is a stray. Linux: state Z or X. macOS: state Z or flag E.
const ended = (state) => /^[ZXx]/.test(state) || (process.platform === "darwin" && state.includes("E"));
const strayOf = (child) => (proc) => proc.pid !== process.pid && proc.pgid !== child.pid && !ended(proc.state);
const traceClock = process.platform === "linux" ? { hz: Number(spawnSync("getconf", ["CLK_TCK"], { encoding: "utf8" }).stdout), boot: Number(/^btime (\d+)$/m.exec(fs.readFileSync("/proc/stat", "utf8"))?.[1]) } : undefined;
function procStrays(child) {
	const token = `${MARKER}=${child.home}`, found = [];
	for (const entry of fs.readdirSync("/proc")) {
		if (!/^\d+$/.test(entry)) continue;
		try {
			if (!fs.readFileSync(`/proc/${entry}/environ`, "utf8").split("\0").includes(token)) continue;
			const fields = fs.readFileSync(`/proc/${entry}/stat`, "utf8").replace(/^.*\) /s, "").split(" ");
			const [state, ppid, pgid] = fields;
			const startedMs = (traceClock.boot + Number(fields[19]) / traceClock.hz) * 1000;
			const startedAt = Number.isFinite(startedMs) ? new Date(startedMs).toISOString() : undefined;
			found.push({ pid: Number(entry), ppid: Number(ppid), pgid: Number(pgid), startedAt, state, command: fs.readFileSync(`/proc/${entry}/cmdline`, "utf8").split("\0").join(" ").trim() });
		} catch {}
	}
	return found.filter(strayOf(child));
}
// Elsewhere `ps e` appends the environment of this user's processes to the command, in one call for all processes.
// A second call gets the plain command, only for the matched pids, so a STRAY line never prints the environment.
const PS_ENV = ["e", "-A", "-ww", "-o", "pid=,pgid=,stat=,command="];
const psCommands = (found) => ["-ww", "-o", "pid=,command=", "-p", found.map((proc) => proc.pid).join(",")];
const PS_OPTIONS = { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 };
function psHolders(child, text) {
	const token = `${MARKER}=${child.home}`;
	return text.split("\n").map((line) => /^\s*(\d+)\s+(\d+)\s+(\S+)\s(.*)$/.exec(line))
		.filter((row) => row?.[4].split(" ").includes(token))
		.map(([, pid, pgid, state]) => ({ pid: Number(pid), pgid: Number(pgid), state }))
		.filter(strayOf(child));
}
function named(found, text) {
	const commands = new Map(text.split("\n").map((line) => /^\s*(\d+)\s(.*)$/.exec(line)).filter(Boolean).map(([, pid, command]) => [Number(pid), command.trim()]));
	// A pid missing from the second call ended between the calls.
	return found.filter((proc) => commands.has(proc.pid)).map((proc) => ({ ...proc, command: commands.get(proc.pid) }));
}
// Synchronous scan, for the signal path: the runner exits right after it.
function straysNow(child) {
	if (process.platform === "linux") return procStrays(child);
	const ps = (args) => spawnSync("ps", args, PS_OPTIONS).stdout ?? "";
	const found = psHolders(child, ps(PS_ENV));
	return found.length ? named(found, ps(psCommands(found))) : found;
}
// The scan at each file end. On a Mac at load 15-31 with about 770 processes, one `ps e` call took 0.05-0.4 s. The call
// runs off the event loop, so other files' output and close events do not wait for it. The second call runs only after
// a match. The Linux /proc scan stays synchronous; its cost is not measured.
async function strays(child) {
	if (process.platform === "linux") return procStrays(child);
	const ps = (args) => new Promise((resolve) => execFile("ps", args, PS_OPTIONS, (_error, stdout) => resolve(stdout ?? "")));
	const found = psHolders(child, await ps(PS_ENV));
	return found.length ? named(found, await ps(psCommands(found))) : found;
}
const endAll = (found) => { for (const proc of found) try { process.kill(proc.pid, "SIGKILL"); } catch {} return found; };
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => {
	for (const child of running) { killGroup(child, "SIGKILL"); endAll(straysNow(child)); fs.rmSync(child.tempDir, { recursive: true, force: true }); }
	if (isolatedHome) fs.rmSync(isolatedHome, { recursive: true, force: true });
	process.exit(130);
});

const COUNTS = ["tests", "pass", "fail", "cancelled", "skipped", "todo"];
const total = Object.fromEntries(COUNTS.map((key) => [key, 0]));
const failed = [];
let timedOut = 0, testTimeouts = 0;
const started = Date.now();

function runFile(file) {
	return new Promise((done) => {
		const fileStarted = Date.now();
		const fileTmp = fs.mkdtempSync(path.join("/tmp", `ampi-t-${process.pid}-`));
		// Each file gets its own HOME and Pi agent directory: a test never reads the owner's home or another file's.
		const home = fs.mkdtempSync(path.join(isolatedHome, "home-"));
		const agentDir = path.join(home, ".pi", "agent");
		fs.mkdirSync(agentDir, { recursive: true });
		// detached: the file and every process it spawns share one process group, which a timeout ends together.
		// Isolation none: this process already is the file's process. Under Node 22 the default isolation also puts
		// --test-timeout on the whole file, so a file whose tests together outlast one test bound failed in CI.
		// The spawn mark sits beside the file's HOME, outside every directory the file sees (scripts/test-spawn-mark.mjs).
		const spawned = `${home}.spawned`;
		const child = spawn(process.execPath, [`--import=${pathToFileURL(spawnMark).href}`, "--test", "--experimental-test-isolation=none", `--test-timeout=${testTimeout}`, "--test-reporter=spec", file], { cwd: root, env: { ...env, HOME: home, PI_CODING_AGENT_DIR: agentDir, TMPDIR: fileTmp, [MARKER]: home, AMPI_TEST_SPAWN_MARK: spawned }, detached: true, stdio: ["ignore", "pipe", "pipe"] });
		child.home = home;
		child.tempDir = fileTmp;
		running.add(child);
		let output = "", timeout;
		child.stdout.on("data", (chunk) => { output += chunk; });
		child.stderr.on("data", (chunk) => { output += chunk; });
		const timer = setTimeout(() => {
			timeout = `TIMEOUT ${name(file)}: still running after ${fileTimeout / 1000} s at load ${load()}; ended its process group. A test or an open handle never ended.`;
			killGroup(child, "SIGTERM");
			setTimeout(() => killGroup(child, "SIGKILL"), 2000).unref();
		}, fileTimeout);
		child.on("close", async (code, signal) => {
			clearTimeout(timer);
			killGroup(child, "SIGKILL");
			// The file stays in `running` until its scan ends, so a signal during the scan still ends its strays.
			// A file that started no process cannot leave one outside its group: its scan is skipped.
			const scan = fs.existsSync(spawned);
			if (scan) scans++;
			const left = scan ? endAll(await strays(child)) : [];
			running.delete(child);
			const tempDirsLeft = fs.existsSync(fileTmp) ? fs.readdirSync(fileTmp).length : 0;
			const ms = Date.now() - fileStarted;
			const slow = output.match(new RegExp(`test timed out after ${testTimeout}ms`, "g"))?.length ?? 0;
			testTimeouts += slow;
			if (!quiet || timeout || code !== 0) process.stdout.write(output.endsWith("\n") || !output ? output : `${output}\n`);
			if (timeout) {
				timedOut++;
				failed.push(`${name(file)} (timeout)`);
				console.log(timeout);
			} else {
				for (const key of COUNTS) total[key] += Number(output.match(new RegExp(`^ℹ ${key} (\\d+)$`, "m"))?.[1] ?? 0);
				if (code !== 0) failed.push(`${name(file)} (${slow ? `${slow} test timeout${slow > 1 ? "s" : ""} at load ${load()}` : `exit ${code ?? signal}`})`);
				else if (left.length) failed.push(`${name(file)} (left ${left.length} process${left.length > 1 ? "es" : ""} running)`);
				else times[name(file)] = Math.round(times[name(file)] ? (times[name(file)] + ms) / 2 : ms);
			}
			for (const proc of left)
				console.log(`STRAY ${name(file)}: pid ${proc.pid} ppid ${proc.ppid ?? "unknown"} pgid ${proc.pgid} startedAt ${proc.startedAt ?? "unknown"} observedAt ${new Date().toISOString()} had not ended when the file did, outside its process group; the runner ended it. Usual causes: a test started a detached process and did not stop it, or did not await its exit. Command: ${proc.command}`);
			console.log(`▸ ${timeout ? "timeout" : code === 0 && !left.length ? "pass" : "fail"} ${name(file)} ${(ms / 1000).toFixed(1)} s`);
			console.log(`LEFTOVER ${name(file)} ${tempDirsLeft} dirs`);
			fs.rmSync(fileTmp, { recursive: true, force: true });
			done();
		});
	});
}

let active = 0;
function pump() {
	while (active < limit && queue.length) {
		active++;
		runFile(queue.shift()).then(() => { active--; if (active || queue.length) pump(); else finish(); });
	}
}
(async () => {
	if (lane && process.env.AMPI_GATE_LOCK_HELD !== "1") {
		await require("./gate-lock.cjs").acquireGateLock(`tests ${lane}`);
		env.AMPI_GATE_LOCK_HELD = "1";
	}
	isolatedHome = fs.mkdtempSync(path.join(os.tmpdir(), "ampi-test-runner-"));
	pooling = true;
	pump();
})();

function finish() {
	fs.rmSync(isolatedHome, { recursive: true, force: true });
	// A deleted or renamed file's time would linger forever and inflate every serial sum (npm run eta counted 174).
	for (const key of Object.keys(times)) if (!fs.existsSync(path.isAbsolute(key) ? key : path.join(testDir, key))) delete times[key];
	try {
		fs.mkdirSync(path.dirname(timesPath), { recursive: true });
		fs.writeFileSync(timesPath, `${JSON.stringify(times, null, 1)}\n`);
	} catch {}
	console.log(`\nfiles ${files.length} · timed out ${timedOut} · ${COUNTS.map((key) => `${key} ${total[key]}`).join(" · ")} · test timeouts ${testTimeouts} · wall ${((Date.now() - started) / 1000).toFixed(1)} s · concurrency ${concurrency} · load ${load()} · stray scans ${scans}`);
	if (failed.length) console.log(`failed files: ${failed.join(", ")}`);
	process.exit(failed.length ? 1 : 0);
}
