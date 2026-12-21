// Type annotations only: Node and Pi's jiti both strip them, so the runtime code is plain JavaScript.
// Observation facts that Pi knows about itself and a carrier would otherwise infer from outside the process:
// the carrier targets this process runs in, and its activity (idle, working, blocked).

/** One carrier target this process runs in: a Herdr pane or a Rex block, with the Rex server when known. */
export type CarrierTarget = { carrier: "herdr" | "rex"; target: string; server?: string };
/** What createActivity reports; `since` is when the state last changed (epoch ms). */
export type Activity = { state: "idle" | "working" | "blocked"; prompt?: string; title?: string; since: number };
/** The Pi extension API member createActivity uses. Event payloads are Pi's and read defensively. */
type ActivityPi = { on(event: string, handler: (event: any) => void): unknown };

/**
 * Carrier targets named by the environment this process started with. Each carrier sets its own variable in
 * the pane it starts. Both can be present when one carrier runs inside the other; the environment does not
 * say which one is inner. A Herdr pane ID can change when a pane moves; the environment keeps the first one.
 */
export function carrierTargetsFrom(env: NodeJS.ProcessEnv = process.env): CarrierTarget[] {
  const targets: CarrierTarget[] = [];
  if (env.HERDR_PANE_ID) targets.push({ carrier: "herdr", target: env.HERDR_PANE_ID });
  if (env.REX_BLOCK) targets.push({ carrier: "rex", target: env.REX_BLOCK, ...(env.REX_SERVER ? { server: env.REX_SERVER } : {}) });
  return targets;
}

/**
 * Activity from Pi extension events.
 * - blocked: an extension UI prompt waits for the user (ui_prompt_start/end, Pi >= 1.7.0). It wins over working,
 *   as in Pi's own OSC 7501 reporter (program-status-reporter.js currentStatus).
 * - working: a run is active (agent_start until agent_settled), or Pi compacts, or Pi is not idle without a run.
 * - idle: otherwise.
 * Pi's own TUI dialogs (startup login and trust, core overlays) emit no extension event, so they are not seen.
 */
export function createActivity(pi: ActivityPi, { now = Date.now, isIdle = () => true }: { now?: () => number; isIdle?: () => boolean } = {}) {
  let runActive = false;
  let compacting = false;
  let prompt: { kind: string; title?: string } | undefined; // the open prompt
  let last: Activity = { state: "idle", since: now() };

  const compute = (): Omit<Activity, "since"> => {
    if (prompt) return { state: "blocked", prompt: prompt.kind, ...(prompt.title ? { title: prompt.title } : {}) };
    if (runActive || compacting || !isIdle()) return { state: "working" };
    return { state: "idle" };
  };
  const current = (): Activity => {
    const next = compute();
    const { since, ...previous } = last;
    last = JSON.stringify(previous) === JSON.stringify(next) ? last : { ...next, since: now() };
    return last;
  };

  pi.on("agent_start", () => {
    runActive = true;
    current();
  });
  pi.on("agent_settled", () => {
    runActive = false;
    current();
  });
  pi.on("session_before_compact", () => {
    compacting = true;
    current();
  });
  for (const name of ["session_compact", "session_compact_failed"])
    pi.on(name, () => {
      compacting = false;
      current();
    });
  // Pi's runner emits start only for the outermost prompt and end when the last one closes (runner.js withUIPrompt).
  pi.on("ui_prompt_start", (event) => {
    prompt = { kind: event?.kind ?? "custom", ...(event?.title ? { title: firstLine(event.title) } : {}) };
    current();
  });
  pi.on("ui_prompt_end", () => {
    prompt = undefined;
    current();
  });

  return {
    current,
    /** A new Session in this process: forget the previous one's run. */
    reset() {
      runActive = compacting = false;
      prompt = undefined;
      last = { state: "idle", since: now() };
    },
  };
}

const firstLine = (text: unknown) => String(text).split(/\r?\n/, 1)[0].slice(0, 200);
