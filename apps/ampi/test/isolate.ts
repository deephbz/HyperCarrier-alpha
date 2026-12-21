// One bootstrap for bare tests, runner tests, and test helpers. Never trust an inherited HOME or Pi agent directory.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import { homedir, tmpdir, userInfo } from "node:os";
import { dirname, join } from "node:path";

// Preserve only the installed Pi program for parity checks, before replacing HOME. No settings or credentials copy.
const version = join(homedir(), ".pi", "agent", "install", "current-version");
if (!process.env.AMPI_PI_DIST && existsSync(version))
	process.env.AMPI_PI_DIST = join(dirname(version), "releases", readFileSync(version, "utf8").trim(), "node_modules", "@earendil-works", "pi-coding-agent", "dist");
// Keep Playwright's browser cache (browser binaries only), so a WebKit test finds its installed build.
process.env.PLAYWRIGHT_BROWSERS_PATH ??= join(homedir(), process.platform === "darwin" ? "Library/Caches/ms-playwright" : ".cache/ms-playwright");
const home = mkdtempSync(join(tmpdir(), "ampi-test-home-"));
const agentDir = join(home, ".pi", "agent");
export function cleanupIsolatedHome(): void { rmSync(home, { recursive: true, force: true }); }
process.once("exit", cleanupIsolatedHome);
process.env.HOME = home;
// Prove that user paths now resolve inside the fresh HOME before any test code runs. Bun caches os.homedir() at
// start, so a HOME set here does not reach it; on 2026-10-29 a Bun run of another suite wrote the operator's ~/.pi.
const resolved = realpathSync(homedir()), operator = realpathSync(userInfo().homedir);
if (resolved !== realpathSync(home) || resolved === operator)
	throw new Error(`HOME isolation failed: os.homedir() is ${resolved}, HOME is ${home}, the operator HOME is ${operator}. This runtime does not follow a HOME set at runtime; run the tests under Node. No test code ran.`);
process.env.PI_CODING_AGENT_DIR = agentDir;
// A writing Git command starts a detached `git maintenance run --auto`. It holds objects/maintenance.lock and can pack
// objects after the command returns, so a test that copies or removes its repository next races it (2026-10-31: a hosted
// macOS run failed cpSync in verify-scope with ENOENT under .git/objects). This config is the only global Git config.
const gitConfig = join(home, ".gitconfig");
writeFileSync(gitConfig, "[maintenance]\n\tauto = false\n[gc]\n\tauto = 0\n");
process.env.GIT_CONFIG_GLOBAL = gitConfig;
mkdirSync(agentDir, { recursive: true });
process.env.AMPI_TEST_MODE = "1";
delete process.env.AMPI_MODEL;
// Pi's provider auth reads these from the environment, so a caller's key signs a test in (2026-10-31: an Amp orb's
// ANTHROPIC_API_KEY failed accounts.test). Match families, not Pi's per-provider table, so a new provider stays out too.
const PROVIDER_CREDENTIAL = /_API_KEY$|^(ANTHROPIC|AWS|AZURE_OPENAI|GOOGLE_CLOUD|GCLOUD)_|^(GOOGLE_APPLICATION_CREDENTIALS|HF_TOKEN|COPILOT_GITHUB_TOKEN)$/;
for (const name of Object.keys(process.env)) if (PROVIDER_CREDENTIAL.test(name)) delete process.env[name];

// Ports 7879-7895 belong to the owner's live hubs and Hosts. A test server bound to one fails with EADDRINUSE while the
// hub runs, and takes the hub's place while it is down. Every server in a test process refuses them before it binds:
// use port 0 and read the bound port back.
export const LIVE_PORTS = { first: 7879, last: 7895 } as const;
/**
 * The port a `listen(…)` call names, when it names a TCP port. A string is read as Node reads it (validatePort in
 * node:internal/validators): trimmed, then `+port` when that is an integer in 0-65535, so " 7879 ", "7879.0",
 * "7.879e3" and "0x1ec7" are 7879. Any other string is a pipe path or a value Node rejects itself.
 */
function listenPort(args: unknown[]): number | undefined {
	const first = args[0];
	const port = typeof first === "object" && first !== null ? (first as { port?: unknown }).port : first;
	if (typeof port === "number") return port;
	if (typeof port !== "string" || port.trim() === "") return undefined;
	const number = +port;
	return number === number >>> 0 && number <= 0xffff ? number : undefined;
}
export const isLivePort = (port: number | undefined) => port !== undefined && port >= LIVE_PORTS.first && port <= LIVE_PORTS.last;
/** `listen` wrapped so that it throws before it calls `underlying` with a live port. Installed below on `net.Server`. */
export function guardListen(underlying: typeof net.Server.prototype.listen): typeof net.Server.prototype.listen {
	return function refuseLivePorts(this: net.Server, ...args: unknown[]) {
		const port = listenPort(args);
		if (isLivePort(port))
			throw Object.assign(new Error(`A test may not bind port ${port}: ${LIVE_PORTS.first}-${LIVE_PORTS.last} belong to the owner's live hubs. Listen on port 0 and read the bound port back.`), { code: "AMPI_LIVE_PORT" });
		return Reflect.apply(underlying, this, args);
	} as typeof underlying;
}
net.Server.prototype.listen = guardListen(net.Server.prototype.listen);
