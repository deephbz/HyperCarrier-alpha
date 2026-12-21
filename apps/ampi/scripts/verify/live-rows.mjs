// Rows h and i, one rule owner: every carrier target that runs Pi is a live Session row, and the Host agent stays up.
// Drivers:
//   - journey H (journeys.mjs) and agent-recovery.ts: the disposable demo hub and its fake carrier, strict;
//   - scripts/smoke-live.mjs (hc-lenses, deploy owner): the live hub and the real carrier (carrier-rex.cjs).
// This module reads only what a driver passes in. It never finds a hub, a key, a port or a carrier on its own.
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { basename } from 'node:path';

// deploy-live.sh runs a copy of this module from a temp directory, so `ws` may resolve only from the checkout cwd.
const WebSocket = (() => { try { return createRequire(import.meta.url)('ws'); } catch { return createRequire(process.cwd() + '/package.json')('ws'); } })();

/**
 * One threads-topic snapshot, read like a tool would. `auth` is either { bearer } or { cookie }; neither is ever
 * printed. Resolves the Session rows as an array.
 */
export async function threadsSnapshot({ port, host, auth, timeoutMs = 5000 }) {
  const threads = (await topicSnapshot({ port, host, auth, topic: { kind: 'threads' }, timeoutMs })).threads;
  return Array.isArray(threads) ? threads : Object.values(threads ?? {});
}

/** One snapshot of any hub topic (for example { kind: 'view', view: 'cos.timeline' }), read the same way. */
export function topicSnapshot({ port, host, auth, topic, timeoutMs = 5000 }) {
  return new Promise((done, fail) => {
    const headers = auth.bearer ? { authorization: `Bearer ${auth.bearer}` } : { cookie: auth.cookie, origin: `http://127.0.0.1:${port}` };
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers });
    const timer = setTimeout(() => { ws.terminate(); fail(new Error(`${topic.view ?? topic.kind} snapshot timed out`)); }, timeoutMs);
    ws.on('open', () => ws.send(JSON.stringify({ t: 'sub', sid: 1, host, topic })));
    ws.on('message', data => {
      const f = JSON.parse(String(data));
      if (f.sid !== 1) return;
      if (f.t === 'end') { clearTimeout(timer); ws.close(); fail(new Error(`${topic.view ?? topic.kind} subscription ended: ${f.reason}`)); return; }
      if (f.t !== 'snap') return;
      clearTimeout(timer); ws.close();
      done(f.value);
    });
    ws.on('error', e => { clearTimeout(timer); fail(e); });
  });
}

/**
 * Row h: each carrier Pi target ({ target, state }) against the Session rows.
 * A target passes when a live row has it as location.pane. With `activity`, a working target must not show idle and
 * an idle target must show idle; state null (the program reports nothing) checks the row only.
 * Returns the per-target problems and whether at most `missingShare` of targets fail.
 */
export function paneCoverage(agents, threads, { activity = true, missingShare = 0 } = {}) {
  const rows = agents.map(a => {
    const t = threads.find(t => t.location?.pane === a.target);
    const problem = !t ? 'missing' : !t.live ? 'not live'
      : activity && a.state === 'working' && t.activity === 'idle' ? 'busy shown idle'
      : activity && a.state === 'idle' && t.activity !== 'idle' ? `idle shown ${t.activity}` : null;
    return { pane: a.target, carrier: a.state, thread: t?.id ?? null, activity: t?.activity ?? null, problem };
  });
  const problems = rows.filter(r => r.problem);
  return {
    carrierPi: agents.length,
    matched: agents.length - problems.length,
    liveThreads: threads.filter(t => t.live).length,
    problems,
    ok: problems.length <= Math.floor(agents.length * missingShare),
  };
}

/**
 * Pi targets of a fake carrier state (test/fake-carrier.cjs `agents`): the demo hub and agent-recovery drivers.
 * The fake reports program status {app: pi, state: agent_status} for a target whose `agent` is pi.
 */
export function fakeCarrierPi(state) {
  return state.agents.filter(a => a.agent === 'pi').map(a => ({ target: a.pane_id, state: a.agent_status ?? null }));
}

/**
 * Pi targets of a real carrier (deploy driver): every target in layout() whose program status names Pi.
 * A target whose status read fails (closed between the two reads) is skipped.
 */
export async function carrierPi(carrier) {
  const ids = (await carrier.layout()).flatMap(g => g.windows.flatMap(w => w.targets.map(t => t.id)));
  const status = await Promise.all(ids.map(id => carrier.programStatus(id).catch(() => null)));
  return ids.flatMap((id, i) => status[i]?.app === 'pi' ? [{ target: id, state: status[i].state ?? null }] : []);
}

/** Row i: pids of the hub's local remote agents (direct children running the agent bootstrap). */
export function agentPids(hubPid) {
  const ps = execFileSync('ps', ['-Ao', 'pid=,ppid=,command='], { encoding: 'utf8' });
  return agentPidsFromPS(ps, hubPid);
}

/** Parse only direct Node bootstrap children. Absolute execPath and PATH-resolved node are equivalent. */
export function agentPidsFromPS(ps, hubPid) {
  return ps.split('\n').map(l => l.trim().split(/\s+/)).filter(p => p[1] === String(hubPid)
    && p[2] && (p[2] === process.execPath || basename(p[2]) === 'node')
    && p[3] === '-e' && p[4]?.startsWith('eval(Buffer')).map(p => Number(p[0])).sort((a, b) => a - b);
}

/**
 * Row i: a sampler of agent pids. It starts at the first sample that finds an agent; `restarts` counts every later
 * change of the pid set, an empty set (agent down) included.
 */
export function agentWatch(hubPid) {
  const seen = [];
  return {
    sample() { const pids = agentPids(hubPid).join(','); if ((seen.length || pids) && seen.at(-1) !== pids) seen.push(pids); return pids; },
    get restarts() { return Math.max(0, seen.length - 1); },
    get history() { return [...seen]; },
  };
}
