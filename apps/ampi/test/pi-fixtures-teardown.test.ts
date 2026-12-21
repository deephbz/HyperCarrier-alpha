import "./bound.ts";
// The Pi fixture teardown (pi-fixtures.ts): it stops every synthetic Arc service that a test started, and it costs no
// stop process for a fixture that started none. Purpose: a leaked Arc service process after a test file is the fault
// this file excludes; a stop process per fixture without a service is the cost it keeps out of every Pi test file.
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { test } from "node:test";
import { tempHome } from "./helpers.ts";
import { stopArcServices } from "./pi-fixtures.ts";

const exited = (pid: number) => {
	const rows = execFileSync("ps", ["-axo", "pid=,stat="], { encoding: "utf8" }).trim().split("\n");
	const state = rows.map(row => row.trim().split(/\s+/)).find(([found]) => Number(found) === pid)?.[1];
	return !state || /^[ZX]/.test(state);
};

test("fixture teardown: a store without a directory gets no stop, a store with one is stopped", async () => {
	const root = tempHome(), absent = join(root, "a", "ampi-arc"), present = join(root, "b", "ampi-arc");
	mkdirSync(present, { recursive: true });
	const stopped: string[] = [];
	assert.deepEqual(await stopArcServices([absent, present], async store => { stopped.push(store); }), [present]);
	assert.deepEqual(stopped, [present], "only a store that exists costs a stop process");
	await assert.rejects(stopArcServices([present], async () => { throw new Error("service did not stop"); }), AggregateError, "a failed stop fails the teardown");
});

test("fixture teardown: a service that a test started and left running is stopped when its file ends", async t => {
	const dir = tempHome(), pidFile = join(dir, "service.pid"), probe = join(dir, "probe.test.ts");
	t.after(() => {
		if (existsSync(pidFile)) try { process.kill(Number(readFileSync(pidFile, "utf8")), "SIGKILL"); } catch {}
	});
	writeFileSync(probe, `
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { test } from "node:test";
import { fixture } from ${JSON.stringify(new URL("./pi-fixtures.ts", import.meta.url).href)};
import { maintainHost } from ${JSON.stringify(new URL("../src/arc/service/client.ts", import.meta.url).href)};
test("starts an Arc service and leaves it to the fixture teardown", async () => {
 fixture();
 const f = fixture();
 const status = await maintainHost({ id: "synthetic", label: "Synthetic", kind: "pi-local", agentConfig: { agentDir: f.agentDir } }, { op: "ensure", timeoutMs: 20000 });
 assert.equal(status.running, true, JSON.stringify(status));
 process.kill(status.pid, 0);
 writeFileSync(${JSON.stringify(pidFile)}, String(status.pid));
});
`);
	const { stdout, stderr } = await promisify(execFile)(process.execPath, ["--test", "--experimental-test-isolation=none", probe], { timeout: 50_000, env: { ...process.env, NODE_TEST_CONTEXT: undefined } });
	assert.ok(existsSync(pidFile), `the probe did not start a service:\n${stdout}${stderr}`);
	const pid = Number(readFileSync(pidFile, "utf8"));
	assert.ok(exited(pid), `Arc service ${pid} outlived the fixture teardown of its test file`);
});
