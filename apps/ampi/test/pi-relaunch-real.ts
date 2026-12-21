// The real operating system as a relaunch-scenario world (pi-relaunch-scenarios.ts World): real processes, signals,
// `ps`, and file-change wake-ups. Purpose: the one place the relaunch tests touch real processes, shared by
// pi-relaunch.test.ts (every scenario, exhaustive lane) and pi-relaunch-host.test.ts (the hub test, fast lane).
import { spawn, spawnSync } from "node:child_process";
import { closeSync, openSync } from "node:fs";
import type { TestContext } from "node:test";
import { Agent, type Fixture, fixture } from "./pi-fixtures.ts";
import { whenFiles } from "./pi-host-fixtures.ts";
import type { Fd, World } from "./pi-relaunch-scenarios.ts";

export function realWorld(t: TestContext): World {
	return {
		fixture: () => fixture(),
		agent: (f: Fixture, cfg: Record<string, unknown>) => Agent.start(f, cfg),
		spawnNode(file, args, env) {
			const child = spawn(process.execPath, [file, ...args], { detached: true, stdio: "ignore", env });
			child.unref();
			return child.pid!;
		},
		alive: (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } },
		kill: (pid) => { try { process.kill(pid, "SIGKILL"); } catch {} },
		selfPid: process.pid,
		signals: () => undefined,
		lstart: (pid) => spawnSync("ps", ["-ww", "-o", "lstart=", "-p", String(pid)], { encoding: "utf8" }).stdout.trim(),
		psArgs: (pid) => spawnSync("ps", ["-ww", "-o", "args=", "-p", String(pid)], { encoding: "utf8" }).stdout.trim(),
		deadPid: () => Number(spawnSync(process.execPath, ["-e", "console.log(process.pid)"], { encoding: "utf8" }).stdout.trim()),
		sleeper(fds: Fd[]) {
			const opened: number[] = [];
			const stdio = fds.map((fd) => (typeof fd === "string" ? fd : (opened.push(openSync(fd.path, "r")), opened.at(-1)!)));
			const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1 << 30)"], { stdio });
			for (const fd of opened) closeSync(fd);
			t.after(() => child.kill("SIGKILL"));
			return child.pid!;
		},
		now: () => Date.now(),
		async until<T>(f: Fixture, get: () => T | undefined | false, what: string, ms = 5000): Promise<T> {
			let v: T | undefined | false;
			await whenFiles(f.dir, () => (v = get()), what, ms);
			return v as T;
		},
	};
}
