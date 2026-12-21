import "./bound.ts";
// Relaunch (pi-backend.md section 5) on real processes: every scenario of pi-relaunch-scenarios.ts with a real agent,
// a real fake carrier (fake-carrier.cjs) and real fake Pi processes. Purpose: the exhaustive-lane check that the
// simulated process table (pi-relaunch-sim.test.ts, fast lane) still matches the operating system: real signals, `ps`,
// `lsof`, Unix sockets, scheduling and timing. Scope: the agent's relaunch; the hub's is pi-relaunch-host.test.ts.
import { relaunchScenarios } from "./pi-relaunch-scenarios.ts";
import { realWorld } from "./pi-relaunch-real.ts";

relaunchScenarios(realWorld);
