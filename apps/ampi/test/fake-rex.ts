// Installs the fake `rex` CLI (fixtures/fake-rex.cjs) in a temp directory for tests that drive carrier-rex.cjs.
import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const FAKE_REX_SCRIPT = fileURLToPath(new URL("./fixtures/fake-rex.cjs", import.meta.url));
/** The fake server's address, as `rex whoami --json` reports it. */
export const FAKE_REX_ENDPOINT = "unix:///fake/rex/server.sock";

export interface FakeRex {
	dir: string;
	bin: string;
	/** Environment for a carrier or process that runs the fake: FAKE_REX_STATE, FAKE_REX_LOG, FAKE_REX_EVENTS. */
	env: NodeJS.ProcessEnv;
	state: string;
	log: string;
	/** Runs a test-only command: `drop-streams`, `down`, `up`, or `resume -b BLOCK JSON`. */
	fake(...args: string[]): void;
}

export function fakeRex(extraEnv: NodeJS.ProcessEnv = {}): FakeRex {
	const dir = mkdtempSync(join(tmpdir(), "fake-rex-"));
	const bin = join(dir, "rex");
	writeFileSync(bin, `#!${process.execPath}\nrequire(${JSON.stringify(FAKE_REX_SCRIPT)}).main();\n`);
	chmodSync(bin, 0o755);
	const state = join(dir, "state.json"), log = join(dir, "calls.jsonl");
	const env = { ...process.env, FAKE_REX_STATE: state, FAKE_REX_LOG: log, FAKE_REX_EVENTS: join(dir, "events.jsonl"), ...extraEnv };
	return { dir, bin, env, state, log, fake: (...args) => void execFileSync(bin, ["__fake", ...args], { env }) };
}
