// Purpose: run the app's tests with one build of Pi Roam's own plugins for the whole run.
// Without that, every test file with a test server builds them again, about 4 of its 14 CPU seconds.
// Scope: `npm test` runs unit. Page tests need Pi Roam 1.11's page stand-ins, which 1.12 dropped.
// Usage: node ci/tests.mjs unit|page [node --test options or files]
// The first import gives this process, and so every test process, a fresh HOME without provider credentials.
import "../../../scripts/test/home.mjs";
import { spawn } from "node:child_process";
import { globSync, mkdtempSync, rmSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { join } from "node:path";

const [kind, ...rest] = process.argv.slice(2);
if (kind !== "unit" && kind !== "page") throw new Error("Usage: node ci/tests.mjs unit|page [node --test options or files]");
const root = join(import.meta.dirname, "..");
process.chdir(root);
const env = { ...process.env };
// As Roam's own runner does (apps/roam/scripts/test.ts). A test server still builds this app's parts each time.
let parts;
if (env.PI_ROAM_FACET_CACHE === undefined) {
	parts = mkdtempSync(join(tmpdir(), "ampi-test-parts-"));
	env.PI_ROAM_FACET_CACHE = parts;
	process.on("exit", () => rmSync(parts, { recursive: true, force: true }));
}

// A file with a test server takes up to 0.6 GB. Node's own choice, one file per core but one, makes a small Mac
// swap and leaves GitHub's machine with two cores half idle.
const atOnce = env.TEST_CONCURRENCY ?? Math.min(4, availableParallelism());
const files = rest.some((word) => /\.test\.tsx?$/.test(word)) ? [] : globSync(`*/test/*.test.${kind === "page" ? "tsx" : "ts"}`).sort();
const child = spawn(process.execPath, [
	...(kind === "page" ? ["--conditions=source"] : []), "--import", `@earendil-works/pi-roam/v1/testing/${kind === "page" ? "page" : "register"}`,
	"--test", ...(kind === "page" ? ["--test-force-exit"] : []), "--test-timeout=120000", `--test-concurrency=${atOnce}`, ...rest, ...files,
], { stdio: "inherit", env });
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => child.kill(signal));
child.on("close", (code) => { process.exitCode = code ?? 1; });
