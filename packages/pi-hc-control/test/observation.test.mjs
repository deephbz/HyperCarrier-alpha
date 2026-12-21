// Observation facts Pi reports about itself: carrier targets from the environment (src/observation.ts),
// and activity from extension events, carried by the status op and the descriptor.
import "./home.mjs";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createControl } from "../src/control.ts";
import { openEndpoint } from "../src/endpoint.ts";
import { carrierTargetsFrom, createActivity } from "../src/observation.ts";

/** @typedef {import("../src/observation.ts").CarrierTarget} CarrierTarget */
/** @typedef {{ sessionId: string; sessionFile: string; carrierTargets: CarrierTarget[]; activity: { state: string; title?: string } }} Status */

/** Pi's extension API as the control uses it; only `on` and `emit` act, the rest are inert. */
function fakePi() {
  /** @type {Map<string, ((event: object) => void)[]>} */
  const handlers = new Map();
  return {
    /** @param {string} name @param {(event: object) => void} fn */
    on(name, fn) {
      handlers.set(name, [...(handlers.get(name) ?? []), fn]);
    },
    /** @param {string} name @param {object} [event] */
    emit(name, event = {}) {
      for (const fn of handlers.get(name) ?? []) fn({ type: name, ...event });
    },
    events: { on() {} },
    sendUserMessage() {},
    getCommands: () => [],
    getThinkingLevel: () => "off",
    setThinkingLevel() {},
    setModel: async () => true,
    setSessionName() {},
  };
}

/** A Session context that is idle and holds no input. */
const idleContext = () => ({ isIdle: () => true, hasPendingMessages: () => false, abort() {}, compact() {}, ui: {} });
/** The status op's value. */
const status = (/** @type {import("../src/control.ts").Reply} */ reply) => /** @type {Status} */ (reply.value);

test("carrier targets come from the pane environment", () => {
  assert.deepEqual(carrierTargetsFrom({}), []);
  assert.deepEqual(carrierTargetsFrom({ HERDR_PANE_ID: "w1-3" }), [{ carrier: "herdr", target: "w1-3" }]);
  assert.deepEqual(carrierTargetsFrom({ REX_BLOCK: "b_42", REX_SERVER: "unix:/synthetic/rex.sock" }), [
    { carrier: "rex", target: "b_42", server: "unix:/synthetic/rex.sock" },
  ]);
  assert.deepEqual(carrierTargetsFrom({ REX_BLOCK: "b_42" }), [{ carrier: "rex", target: "b_42" }]);
  // One carrier inside the other: both are reported; the environment does not order them.
  assert.equal(carrierTargetsFrom({ HERDR_PANE_ID: "w1-3", REX_BLOCK: "b_42" }).length, 2);
});

test("activity: idle, working, blocked from extension events", () => {
  const pi = fakePi();
  let clock = 1000;
  let idle = true;
  const activity = createActivity(pi, { now: () => clock, isIdle: () => idle });
  assert.deepEqual(activity.current(), { state: "idle", since: 1000 });

  clock = 2000;
  pi.emit("agent_start");
  assert.deepEqual(activity.current(), { state: "working", since: 2000 });

  // A permission dialog during the run: blocked wins over working, as in Pi's own OSC 7501 reporter.
  clock = 3000;
  pi.emit("ui_prompt_start", { kind: "confirm", title: "Allow rm -rf build?\n/details/path" });
  assert.deepEqual(activity.current(), { state: "blocked", prompt: "confirm", title: "Allow rm -rf build?", since: 3000 });

  clock = 4000;
  pi.emit("ui_prompt_end", { kind: "confirm" });
  assert.deepEqual(activity.current(), { state: "working", since: 4000 });

  // `since` stays while the state does not change.
  clock = 4500;
  assert.equal(activity.current().since, 4000);

  clock = 5000;
  pi.emit("agent_settled", { aborted: false });
  assert.deepEqual(activity.current(), { state: "idle", since: 5000 });

  // Compaction outside a run is work.
  clock = 6000;
  pi.emit("session_before_compact");
  assert.equal(activity.current().state, "working");
  pi.emit("session_compact");
  assert.equal(activity.current().state, "idle");

  // Pi busy without an event (branch summary): working by Pi's own idle check.
  idle = false;
  assert.equal(activity.current().state, "working");
  idle = true;

  // A prompt while idle (an extension command asks a question) is blocked too.
  pi.emit("ui_prompt_start", { kind: "input" });
  assert.deepEqual(activity.current(), { state: "blocked", prompt: "input", since: clock });
});

test("status carries activity and carrier targets beside the existing Session fields", async () => {
  const pi = fakePi();
  /** @type {CarrierTarget[]} */
  const carrierTargets = [{ carrier: "rex", target: "b_7" }];
  const control = createControl(pi, { carrierTargets, stamp: null });
  const ctx = idleContext();
  control.attach(ctx, { sessionId: "s-1", sessionFile: "/synthetic/s-1.jsonl", nonce: "n" });

  let reply = await control.handle({ id: 1, op: "status" });
  assert.equal(reply.ok, true);
  assert.equal(status(reply).sessionId, "s-1");
  assert.equal(status(reply).sessionFile, "/synthetic/s-1.jsonl");
  assert.deepEqual(status(reply).carrierTargets, carrierTargets);
  assert.equal(status(reply).activity.state, "idle");

  pi.emit("agent_start");
  pi.emit("ui_prompt_start", { kind: "select", title: "Pick a branch" });
  reply = await control.handle({ id: 2, op: "status" });
  assert.equal(status(reply).activity.state, "blocked");
  assert.equal(status(reply).activity.title, "Pick a branch");

  // A new Session in the same process starts idle.
  control.attach(ctx, { sessionId: "s-2", sessionFile: "/synthetic/s-2.jsonl", nonce: "n" });
  reply = await control.handle({ id: 3, op: "status" });
  assert.equal(status(reply).activity.state, "idle");
  control.detach();
});

test("descriptor names the carrier targets, so a reader joins them without a socket call", async () => {
  const agentDir = mkdtempSync(join(tmpdir(), "hc-obs-"));
  try {
    /** @type {CarrierTarget[]} */
    const carrierTargets = [{ carrier: "rex", target: "b_9", server: "unix:/synthetic/rex.sock" }];
    const endpoint = await openEndpoint({
      agentDir,
      sessionId: "s-2",
      sessionFile: "/synthetic/s-2.jsonl",
      version: "test",
      handle: () => ({}),
      listen: async () => ({ close: async () => {} }),
      carrierTargets,
    });
    const descriptor = JSON.parse(readFileSync(endpoint.descriptorPath, "utf8"));
    assert.deepEqual(descriptor.carrierTargets, carrierTargets);
    // A reload keeps them in the reloading descriptor.
    await endpoint.close({ reloading: { targetStamp: null, deadline: 1 } });
    const held = JSON.parse(readFileSync(endpoint.descriptorPath, "utf8"));
    assert.equal(held.state, "reloading");
    assert.deepEqual(held.carrierTargets, carrierTargets);
  } finally {
    rmSync(agentDir, { recursive: true, force: true });
  }
});
