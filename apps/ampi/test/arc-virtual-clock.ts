// A virtual clock for the resident Arc service process in tests.
// The preload mocks Date and setInterval only in the `_locked` process that an `ensure` launches, so the
// service's poll interval and scheduler clock move only when a test advances them. Every other process that
// inherits NODE_OPTIONS (hub agent, manager, model) keeps real time. advance() ticks the service clock over a
// Unix socket and returns the elapsed virtual time, the interval callbacks run so far, and the new virtual now.
// poll() runs the interval callbacks once more at the current virtual time, without advancing it; a test uses it
// to prove that a scan finished before the next poll; scanned() builds that barrier from it.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createConnection } from "node:net";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

export type ClockReply = { elapsed: number; ticks: number; now: number };

export function serviceClock(dir: string) {
 const address = join(dir, "clock.sock"), preload = join(dir, "clock.mjs");
 writeFileSync(preload, `
import { mock } from 'node:test';
import { createServer } from 'node:net';
import { isMainThread } from 'node:worker_threads';
import { rmSync } from 'node:fs';
if (isMainThread && process.argv[2] === '_locked' && JSON.parse(process.argv[3]).op === 'ensure') {
 rmSync(${JSON.stringify(address)}, { force: true });
 mock.timers.enable({ apis: ['Date', 'setInterval'], now: Date.now() });
 let ticks = 0;
 const interval = globalThis.setInterval, polls = [];
 globalThis.setInterval = (callback, ms, ...args) => { const run = () => { ticks++; callback(...args); }; polls.push(run); return interval(run, ms); };
 const server = createServer(socket => {
  socket.once('data', data => {
   const before = Date.now();
   if (String(data) === 'poll') for (const run of polls) run(); else mock.timers.tick(Number(data));
   socket.end(JSON.stringify({ elapsed: Date.now() - before, ticks, now: Date.now() }));
  });
 });
 await new Promise(resolve => server.listen(${JSON.stringify(address)}, resolve));
}
`);
 function send(command: string) {
  return new Promise<ClockReply>((resolve, reject) => {
   const socket = createConnection(address); let body = "";
   socket.setTimeout(5000, () => socket.destroy(new Error("Arc service clock did not reply")));
   socket.once("connect", () => socket.write(command)); socket.on("data", data => body += data);
   socket.once("error", reject); socket.once("end", () => { try { resolve(JSON.parse(body)); } catch (e) { reject(e); } });
  });
 }
 const poll = () => send("poll");
 // A barrier for a "nothing happened" check at the current virtual time, without advancing it. Each probe is a
 // one-message Pi Session below the Arc floor, so it never builds. A scan records each new trigger in schedule.json
 // before it dispatches due Builds. The first probe can land in a scan that was already running; the second is
 // written after the first was recorded, so a later scan records it. Then every scan that started before this
 // call, including its dispatch step, has completed. arc-v2-fixture.ts scanned() states the same barrier.
 let probes = 0;
 // until is the caller's bounded condition wait.
 async function scanned(agentDir: string, until: (check: () => boolean, label: string) => Promise<void>) {
  const sessions = join(agentDir, "sessions"), schedule = join(agentDir, "ampi-arc", "schedule.json");
  mkdirSync(sessions, { recursive: true });
  for (let n = 0; n < 2; n++) {
   const id = `scan-probe-${++probes}`;
   writeFileSync(join(sessions, `${id}.jsonl`), [{ type: "session", version: 3, id, timestamp: "2026-01-01T00:00:00Z", cwd: "/synthetic/probe" },
    { type: "message", id, parentId: null, timestamp: "2026-01-01T00:00:00Z", message: { role: "user", content: "Synthetic scan probe." } }].map(row => JSON.stringify(row)).join("\n") + "\n");
   // A poll during a running scan starts none, so poll again until a scan records the probe.
   let polling: Promise<unknown> | undefined, failure: unknown;
   await until(() => {
    if (failure) throw failure;
    try { if (JSON.parse(readFileSync(schedule, "utf8"))[`pi:${id}`]?.seen === id) return true; } catch {}
    polling ??= poll().catch(e => { failure = e; }).finally(() => { polling = undefined; });
    return false;
   }, `Arc service scan of ${id}`);
   await polling;
  }
 }
 return { env: { NODE_OPTIONS: `--import=${pathToFileURL(preload).href}` }, advance: (ms: number) => send(String(ms)), poll, scanned };
}
