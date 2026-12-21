// AmPi Pi remote agent (v2; contract: apps/ampi/docs/pi-backend.md section 2).
// Evolved from the retired Session Mirror's remote agent.
// Sent inline over `ssh -T <alias> node -` (or run locally); nothing is installed. Zero dependencies.
// Config: HCM_CFG = base64 JSON. Stdout: one JSON frame per line. Stdin: one JSON command per line.
//
// Out: hello, reset/chunk (Session bytes), alias {path, canonical} (a copied path names another copied path's file), agents {agents, panes, layout}, teams, limits, ack, live, beat, status.
// In:  {t:'submit', id, session, pane?, text, deliverAs: 'steer'|'followUp', images?: [{data, mimeType}]}
//        images go only through a live control; text may then be empty
//      {t:'submit', id, pane, expectSession, text, deliverAs}   a spawned Session with no file yet (pane from the ledger)
//      {t:'abort', id, session, pane?}
//      {t:'commands', id, session}           slash commands, models and thinking levels from the live control
//      {t:'command', id, session, pane?, name, args?, key?, abort?, deliverAs?}
//                                            one typed slash command: through the live control, or with none, typed into
//                                            an empty editor in the bound pane with Enter, where Pi's TUI runs it; never
//                                            a control submit
//      {t:'screen', id, session, pane, ms}   stream a pane's screen for ms
//      {t:'watch', panes:[...]}              live screen of watched panes while active
//      {t:'spawn', id, requestId, sessionId | resume, cwd, beside?, direction?, label?, name?, prompt?}
//                                            new Pi agent in a carrier target (contract section 5), once per requestId
//      {t:'close', id, session, pane, lastPane?}   close a Session's pane
//      {t:'relaunch', id, requestId, session, pane, force?, check?, budgetMs?}
//                                            stop Pi in its pane and start it on the same Session file there
//                                            (contract section 5); `check` reports what a relaunch would lose
//   One live Pi per Session file: a resume `spawn` and a relaunch refuse `already_running`, naming the holder, while
//   a live control descriptor in any known control dir (this agent dir's, ~/.pi/agent's) names the file, whatever
//   carrier runs that Pi. A Pi without a live pi-hc-control endpoint there is not seen (sessionHolders).
//   A `submit`, `commands` or `command` frame may carry `holdMs`: how long a send may wait for a relaunched Pi.
//
// Writes route to the Session's hc-control socket when its descriptor is live (same file, same nonce);
// otherwise to carrier keys after rechecking the exact target<->Session binding (plan D1, D3). The terminal carrier
// (Rex) is reached only through the carrier seam (carrier.cjs); `pane` in frames is a carrier target id, `workspace` a
// carrier group and `tab` a carrier window.
//
// cfg (all optional):
//   host            Host ID reported in hello (default os.hostname(); the hub knows the SSH alias)
//   offsets         { path: byteOffset } already copied by the hub
//   tailBytes       0 = ship whole Sessions
//   pollMs, discoverMs, teamsMs, teams, ptbObservation
//   carrierModules  { file name: source } of carrier.cjs and its implementation, from the hub (agent-modules.ts)
//   carrierEntry    the implementation's file name in carrierModules (default carrier-rex.cjs)
//   carrierModule   a module file to load instead (tests: test/fake-carrier.cjs)
//   carrierServer, carrierOptions   passed to the module's createCarrier
//   statusRefreshMs how often every target's program status is read again (default 10000)
//   agentDir        Pi agent dir (default $PI_CODING_AGENT_DIR or ~/.pi/agent)
//   autoCompactResolve  hc-auto-compact's settings resolver as a data: module URL, from the hub (agent-modules.ts)
//   controlStamp    the pi-hc-control build the hub expects; each status op names it as `expect`, and a control on
//                   the same protocol updates itself to it (pi-hc-control update.ts)
//   controlStatusMs status query timeout per socket (default 500)
//   controlSubmitMs submit/abort reply timeout (default 130000; the extension waits up to 120 s on compaction)
//   keys.followUp   key tokens that queue the typed text as a follow-up. Default ['alt+enter'].
//   keys.interrupt  key tokens that interrupt a turn. Default ['esc'].
//   agentStartMs    how long a typed start waits for Pi to report itself ready (OSC 7501 app=pi) (default 30000)
//   shellReadyMs    how long a start waits for the target's shell to own the terminal (default 15000)
//   shellSettleMs   relaunch: how long the shell's prompt row must stay the same before AmPi types (default 1000)
//   spawnControlMs  spawn: how long the first prompt waits for the new Pi's control before it is typed (default 5000)
//   promptEndPattern relaunch: a RegExp source the prompt row must match (default [❯$%#>➜λ»]$)
//   relaunchStopMs  how long a relaunch waits for Pi to exit after SIGTERM (default 10000)
//   relaunchControlMs  how long a relaunch waits for the new Pi's control socket (default 10000)
const fs = require('fs');
const crypto = require('crypto');
const cp = require('child_process');
const net = require('net');
const path = require('path');
const os = require('os');

const cfg = JSON.parse(Buffer.from(process.env.HCM_CFG || 'e30=', 'base64').toString());
// Consume transport payload before any child starts. The Arc bundle can exceed
// Linux's 128 KiB limit for one environment or argv string.
delete process.env.HCM_CFG;
// The pi-hc-control protocol this AmPi speaks (host.ts sends endpoint.ts SCHEMA).
const CONTROL_PROTOCOL = cfg.controlProtocol;

// ---- perf trace ----
// With AMPI_TRACE=<runDir> the agent records Chrome Trace Event spans on the Unix-epoch µs clock: frames sent,
// carrier calls, control requests, Session reads. It writes <runDir>/trace-<pid>-0.json on exit. Args hold no text or
// paths. Off, each site is one boolean check. The hub evals this file, so the tracer is inline.
const traceDir = process.env.AMPI_TRACE || '';
const tracing = traceDir !== '';
const TRACE_MAX = 200_000;
const traceEvents = tracing ? [
  { ph: 'M', name: 'process_name', pid: process.pid, tid: 0, args: { name: `remote-agent:${cfg.host || os.hostname()}` } },
  { ph: 'M', name: 'thread_name', pid: process.pid, tid: 0, args: { name: 'main' } },
] : null;
let traceDropped = 0;
const traceNow = () => Math.round((performance.timeOrigin + performance.now()) * 1000); // whole µs for Perfetto
function traceSpan(name, cat, ts, args) {
  if (traceEvents.length >= TRACE_MAX) { traceDropped++; return; }
  traceEvents.push({ ph: 'X', name, cat, ts, dur: traceNow() - ts, pid: process.pid, tid: 0, ...(args ? { args } : {}) });
}
function traceFlush() {
  if (traceDropped) traceEvents.push({ ph: 'i', s: 'p', name: 'trace-dropped', cat: 'startup', ts: traceNow(), pid: process.pid, tid: 0, args: { events: traceDropped } });
  try { fs.writeFileSync(path.join(traceDir, `trace-${process.pid}-0.json`), JSON.stringify({ traceEvents })); } catch {}
}
if (tracing) {
  process.on('exit', traceFlush);
  // quit() exits after Arc launch work drains; the exit hook writes the trace.
}
const offsets = cfg.offsets || {};
const tailBytes = cfg.tailBytes || 0;
const pollMs = cfg.pollMs ?? 250;
const discoverMs = cfg.discoverMs ?? 2000;
const maxChunk = 1_000_000;
const agentDir = cfg.agentDir || process.env.PI_CODING_AGENT_DIR || path.join(os.homedir(), '.pi/agent');
const controlDir = path.join(agentDir, 'hc-control');
const controlStatusMs = cfg.controlStatusMs ?? 500;
const controlSubmitMs = cfg.controlSubmitMs ?? 130_000;
const agentStartMs = cfg.agentStartMs ?? 30_000;
const shellReadyMs = cfg.shellReadyMs ?? 15_000;
const shellSettleMs = cfg.shellSettleMs ?? 1000;
const relaunchStopMs = cfg.relaunchStopMs ?? 10_000;
const relaunchControlMs = cfg.relaunchControlMs ?? 10_000;
const spawnControlMs = cfg.spawnControlMs ?? 5000;
const keys = {
  followUp: ['alt+enter'],
  interrupt: ['esc'],
  ...(cfg.keys || {}),
};

// ---- Output: one frame per line on fd 1 ----
// The hub can read slowly (load, a busy event loop). Frames wait in this queue with one write in flight; the
// kernel never sees one huge writev, which macOS refuses with ENOBUFS. Transient errors retry. Only a closed
// hub (EPIPE and kin) ends the agent. process.stdout stays unused: its first error destroys the stream.
// Responses to hub requests (`ack`) take their own queue and go out at the next frame boundary, so an action's
// answer never waits behind megabytes of Session bytes. Each queue keeps its order. No response depends on a
// queued Session frame: a forget succeeds only when the hub already holds every byte of that file.
// Every Arc frame takes the same queue. One Arc stream split over two queues let a status overtake the receipt it
// reports, and the hub showed a finished Build beside the previous receipt.
const outQ = [], ackQ = [];
let outHead = null; // the frame being written; frames never interleave
let outBytes = 0, outBusy = false, outRetry = 0;
const outHigh = 8 << 20; // pump() waits above this backlog
const outMax = 1 << 30; // the hub stopped reading
const transient = new Set(['EAGAIN', 'EWOULDBLOCK', 'ENOBUFS', 'ENOMEM', 'EINTR']);
let arcRelay, quitting = false;
async function quit(code, reason) {
  if (quitting) return;
  quitting = true;
  try { fs.writeSync(2, `remote-agent exit ${code}: ${reason}\n`); } catch {}
  try { await (await arcRelay)?.close(); } finally { process.exit(code); }
}
for (const [sig, n] of [['SIGTERM', 15], ['SIGHUP', 1], ['SIGINT', 2]]) process.on(sig, () => quit(128 + n, sig));
function out(o) {
  if (quitting) return;
  const ts = tracing ? traceNow() : 0;
  const b = Buffer.from(JSON.stringify(o) + '\n');
  (o.t === 'ack' || o.t.startsWith('arc.') ? ackQ : outQ).push(b); outBytes += b.length;
  if (outBytes > outMax) quit(1, `stdout backlog ${outBytes} bytes; the hub stopped reading`);
  flush();
  // The span covers serialize and enqueue; the write itself is asynchronous.
  if (tracing) traceSpan(`frame ${o.t}`, 'ipc', ts, { bytes: b.length, backlog: outBytes });
}
// One positioned read of a Session file, traced by size only.
function readAt(fd, buf, len, pos) {
  if (!tracing) return fs.readSync(fd, buf, 0, len, pos);
  const ts = traceNow(), n = fs.readSync(fd, buf, 0, len, pos);
  traceSpan('read', 'io', ts, { bytes: n });
  return n;
}
function flush() {
  if (outBusy) return;
  const b = outHead || ackQ.shift() || outQ.shift();
  if (!b) return;
  outHead = b; outBusy = true;
  fs.write(1, b, 0, b.length, null, (err, n) => {
    outBusy = false;
    if (err) {
      if (!transient.has(err.code)) return quit(0, `stdout ${err.code || err.message}`);
      return setTimeout(flush, Math.min(1000, 5 * 2 ** Math.min(outRetry++, 8)));
    }
    outRetry = 0; outBytes -= n;
    outHead = n < b.length ? b.subarray(n) : null;
    flush();
  });
}
const tracked = new Map(); // path -> { offset }
const forgotten = new Map(Object.entries(cfg.forgotten || {})); // path -> source watermark; unchanged old Team records cannot recopy it

// ---- Carrier (plan D2: carrier.cjs is the one seam; this agent calls nothing else) ----
// The Host's terminal carrier (Rex on dev/rex). The hub ships carrier.cjs and its implementation inline as
// `cfg.carrierModules` ({ file name: source }, entry `cfg.carrierEntry`, default carrier-rex.cjs), because the agent
// runs from stdin with no files beside it. `cfg.carrierModule` names a module file instead (tests: a fake carrier).
// Run as a file with neither, the agent loads carrier-rex.cjs beside it. The module exports createCarrier(options).
// name -> exports, over the modules the hub shipped; null when it shipped none. The seam's helpers come from here
// even when `cfg.carrierModule` replaces the implementation.
const loadShipped = (() => {
  const sources = cfg.carrierModules;
  if (!sources || typeof sources !== 'object') return null;
  const loaded = new Map();
  const load = (name) => {
    if (loaded.has(name)) return loaded.get(name).exports;
    if (typeof sources[name] !== 'string') throw new Error(`the hub did not ship carrier module ${name}`);
    const mod = { exports: {} };
    loaded.set(name, mod);
    const req = (spec) => /^\.\.?\//.test(spec) ? load(path.basename(spec)) : require(spec);
    new Function('module', 'exports', 'require', sources[name])(mod, mod.exports, req);
    return mod.exports;
  };
  return load;
})();
function loadCarrierModule() {
  if (typeof cfg.carrierModule === 'string' && cfg.carrierModule) return require(cfg.carrierModule);
  if (loadShipped) return loadShipped(cfg.carrierEntry || 'carrier-rex.cjs');
  return require(path.join(__dirname, 'carrier-rex.cjs'));
}
/** The seam's own helpers (carrier.cjs): shipped by the hub, else beside this file. Null when neither loads. */
function loadSeam() {
  try { return loadShipped ? loadShipped('carrier.cjs') : require(path.join(__dirname, 'carrier.cjs')); } catch { return null; }
}
let carrier = null, seam = null;
try {
  const m = loadCarrierModule();
  const make = m.createCarrier ?? m.createRexCarrier;
  carrier = make({ server: cfg.carrierServer || 'local', ...(cfg.carrierOptions || {}) });
  seam = loadSeam();
  process.stderr.write('remote-agent carrier: loaded\n');
} catch (e) {
  process.stderr.write(`remote-agent carrier: none (${String(e?.message || e).slice(0, 200)})\n`);
}
let carrierId = null; // identity() of the last successful check: { carrier, server, version, apiRevision }
let carrierReady = false, checking, stream = null, unsubscribe = null;
// Each check emits one status frame, as each discovery pass did before; the hub shows the last one.
function checkCarrier() {
  if (!carrier) {
    out({ t: 'status', state: 'no terminal carrier on this host', at: Date.now() });
    return Promise.resolve(false);
  }
  const ts = tracing ? traceNow() : 0;
  checking ||= carrier.identity().then((id) => { carrierId = id; return { ok: true }; }, (e) => ({ ok: false, why: String(e?.message || e).slice(0, 200) }))
    .then(({ ok, why }) => {
      if (tracing) traceSpan('carrier identity', 'ipc', ts, { ok });
      carrierReady = ok;
      out({ t: 'status', state: ok ? 'live' : `carrier unreachable: ${why}`, at: Date.now() });
      if (ok && !unsubscribe) subscribe();
      return ok;
    }).finally(() => { checking = null; });
  return checking;
}
// Carrier error codes as the hub sees them. `unreachable` and `unknown` say nothing about whether a write landed.
const CARRIER_CODES = { unreachable: 'carrier_unavailable', not_found: 'not_found', busy: 'busy', refused: 'refused', unknown: 'carrier_failed' };
const AMBIGUOUS = new Set(['carrier_unavailable', 'carrier_failed']);
/**
 * One carrier request. Returns { value } | { error: { code, message } }. A carrier that cannot be reached marks the
 * carrier unchecked, so the next request checks it first.
 */
async function carrierCall(method, ...args) {
  if (!carrier) return { error: { code: 'no_route', message: 'no terminal carrier on this host' } };
  if (!carrierReady && !await checkCarrier()) return { error: { code: 'carrier_unavailable', message: 'the terminal carrier on this host does not answer' } };
  const ts = tracing ? traceNow() : 0;
  try {
    return { value: await carrier[method](...args) };
  } catch (e) {
    const code = CARRIER_CODES[e?.code] ?? 'carrier_failed';
    if (code === 'carrier_unavailable') { carrierReady = false; out({ t: 'status', state: 'carrier check required', at: Date.now() }); }
    return { error: { code, message: String(e?.message || e).slice(0, 500) } };
  } finally {
    // Only the method: arguments can carry the owner's text.
    if (tracing) traceSpan(`carrier ${method}`, 'ipc', ts);
  }
}

// Program status (OSC 7501) per target, kept current by the carrier's event stream; a `resync` (after every
// (re)subscribe) drops it, and a full refresh runs every statusRefreshMs anyway, so a missed event heals.
const statusRefreshMs = cfg.statusRefreshMs ?? 10_000;
const statusCache = new Map(); // target -> ProgramStatus | null
const resumeCache = new Map(); // target -> ResumeRecord | null
const statusWaiters = new Set(); // wake-ups for waitStatus
let statusFreshAt = 0, soon = null;
function rediscoverSoon() { soon ||= setTimeout(() => { soon = null; rediscover(); }, 100); }
function onCarrierEvent(ev) {
  if (!ev || typeof ev !== 'object') return;
  if (ev.type === 'resync') { statusCache.clear(); resumeCache.clear(); statusFreshAt = 0; rediscoverSoon(); }
  else if (ev.type === 'program_status') { statusCache.set(ev.target, ev.status ?? null); resumeCache.delete(ev.target); rediscoverSoon(); }
  else if (ev.type === 'process') resumeCache.delete(ev.target);
  else {
    if (ev.target) { statusCache.delete(ev.target); resumeCache.delete(ev.target); }
    rediscoverSoon();
  }
  for (const w of statusWaiters) w();
}
function subscribe() {
  try { unsubscribe = carrier.events(onCarrierEvent, (s) => { stream = s; }); } catch (e) {
    process.stderr.write(`remote-agent carrier events: ${String(e?.message || e).slice(0, 200)}\n`);
  }
}
/** The program status of each target, from the cache; reads the ones it lacks (all of them when the cache is old). */
async function refreshStatuses(targets) {
  const full = stream !== 'connected' || Date.now() - statusFreshAt > statusRefreshMs;
  const read = full ? targets : targets.filter((t) => !statusCache.has(t));
  await Promise.all(read.map(async (t) => {
    const r = await carrierCall('programStatus', t);
    if (!r.error) statusCache.set(t, r.value ?? null);
  }));
  if (full) { statusFreshAt = Date.now(); for (const t of statusCache.keys()) if (!targets.includes(t)) statusCache.delete(t); }
}
/** The resume record of a target (OSC 7577), cached until its status or process changes. */
async function resumeOf(target) {
  if (resumeCache.has(target)) return resumeCache.get(target);
  const r = await carrierCall('resume', target);
  if (r.error) return null;
  resumeCache.set(target, r.value ?? null);
  return r.value ?? null;
}
/** Waits until `pred(programStatus(target))`, woken by carrier events and at most every 500 ms. Null on timeout. */
async function waitStatus(target, pred, ms) {
  const until = Date.now() + ms;
  for (;;) {
    const r = await carrierCall('programStatus', target);
    if (!r.error) { statusCache.set(target, r.value ?? null); if (pred(r.value ?? null)) return r.value; }
    const left = until - Date.now();
    if (left <= 0) return null;
    await new Promise((resolve) => {
      const wake = () => { statusWaiters.delete(wake); clearTimeout(timer); resolve(); };
      const timer = setTimeout(wake, Math.min(500, left));
      statusWaiters.add(wake);
    });
  }
}

// Carrier target ids compare without a kind prefix: Pi reports its own target from its environment (REX_BLOCK), which
// may omit the `block:` prefix the carrier's ids carry.
const targetKey = (id) => String(id ?? '').replace(/^[a-z]+:/, '');
const sameTarget = (a, b) => !!a && !!b && targetKey(a) === targetKey(b);
/**
 * Whether a target a Pi reports (CarrierTarget.server: the REX_SERVER its process saw) is on the server this agent
 * reaches (identity().server), through the seam's sameServer, never ===. A side that is unknown, or not an address
 * (a host label), proves nothing and counts as the same server: the target check at use time still applies.
 */
const ADDRESS_RE = /^(?:[a-z][a-z0-9+.-]*:\/\/|\/)/i;
function onServer(reported, mine = carrierId?.server) {
  if (typeof reported !== 'string' || typeof mine !== 'string' || !ADDRESS_RE.test(reported) || !ADDRESS_RE.test(mine)) return true;
  return typeof seam?.sameServer === 'function' ? seam.sameServer(reported, mine) : reported === mine;
}
/** The carrier targets a live control says its Pi runs in (pi-hc-control carrierTargets, plan D1), for this carrier. */
function controlTargets(r) {
  const kind = carrierId?.carrier;
  const all = [...(Array.isArray(r?.value?.carrierTargets) ? r.value.carrierTargets : []), ...(Array.isArray(r?.descriptor?.carrierTargets) ? r.descriptor.carrierTargets : [])];
  return all.filter((t) => t && typeof t.target === 'string' && (!kind || t.carrier === kind) && onServer(t.server)).map((t) => t.target);
}
/**
 * The Session a resume record names (`pi --session <uuid | file>`), or null. The record's command is an argv (a
 * string from older carriers); it can hold secrets, so only the Session reference leaves this function.
 */
function resumeRef(rec) {
  const cmd = rec?.command;
  if (Array.isArray(cmd)) {
    for (let i = 0; i < cmd.length; i++) {
      const a = String(cmd[i]);
      if (a === '--session' && typeof cmd[i + 1] === 'string' && cmd[i + 1]) return cmd[i + 1];
      if (a.startsWith('--session=') && a.length > 10) return a.slice(10);
    }
    return null;
  }
  const m = /(?:^|\s)--session(?:=|\s+)(['"]?)([^'"\s]+)\1/.exec(String(cmd ?? ''));
  return m ? m[2] : null;
}
// ---- Session byte shipping ----
// One Session file, one path. Sources can name a file through a symlinked directory (an agent-dir overlay that links
// `sessions`): paths are compared by realpath, and every path takes the spelling this agent saw first for its file,
// so the file is copied once and its pane, control and Team membership join one copy.
const spellings = new Map(); // realpath -> the first path seen for that file
const aliases = new Map(); // a copied path that names another copied path's file -> that path
// The realpath of the nearest existing ancestor, joined with the rest: Pi writes the file only with the first message,
// and a copied file can outlive its directory.
function realOf(abs) {
  for (let dir = abs, rest = ''; ; rest = path.join(path.basename(dir), rest), dir = path.dirname(dir)) {
    try { return path.join(fs.realpathSync.native(dir), rest); } catch {}
    if (path.dirname(dir) === dir) return null;
  }
}
function sessionPath(p) {
  const abs = path.resolve(p);
  const real = realOf(abs);
  if (real === null) return abs;
  const first = spellings.get(real);
  if (first !== undefined) return first;
  spellings.set(real, abs);
  return abs;
}
function track(p, live = false) {
  p = sessionPath(p);
  if (tracked.has(p)) return;
  let size = 0;
  try {
    const st = fs.statSync(p); size = st.size;
    const old = forgotten.get(p);
    if (!live && old && old.size === size && old.mtimeMs === st.mtimeMs) return;
    forgotten.delete(p);
  } catch { return; }
  let offset = offsets[p];
  let truncatedHead = false;
  if (offset === undefined || offset > size) {
    offset = tailBytes ? Math.max(0, size - tailBytes) : 0;
    if (offset > 0) {
      // Align the start to a line boundary so every shipped line parses.
      const fd = fs.openSync(p, 'r');
      const buf = Buffer.alloc(Math.min(65536, size - offset));
      readAt(fd, buf, buf.length, offset);
      fs.closeSync(fd);
      const nl = buf.indexOf(10);
      offset = nl < 0 ? size : offset + nl + 1;
      truncatedHead = true;
    }
    out({ t: 'reset', path: p, offset, truncatedHead });
  }
  tracked.set(p, { offset });
}

// Offset just past the last complete line before `size`, never below `from`. A tail block holds it unless the last
// line is longer than the block.
function wholeEnd(p, from, size) {
  const fd = fs.openSync(p, 'r');
  try {
    for (let end = size; end > from;) {
      const len = Math.min(65536, end - from), buf = Buffer.alloc(len);
      readAt(fd, buf, len, end - len);
      const nl = buf.lastIndexOf(10);
      if (nl >= 0) return end - len + nl + 1;
      end -= len;
    }
    return from;
  } finally { fs.closeSync(fd); }
}

function pump() {
  if (outBytes > outHigh) return; // backpressure: the next tick ships the rest
  for (const [p, st] of tracked) {
    let size, whole;
    try { size = fs.statSync(p).size; } catch { continue; }
    if (size < st.offset) { st.offset = 0; out({ t: 'reset', path: p, offset: 0, truncatedHead: false }); }
    // `size` on each chunk is the file's whole-line length at this stat. A copy shorter than it is still loading;
    // an unfinished last line (a live write, a crash-cut tail) never counts.
    if (size > st.offset) try { whole = wholeEnd(p, st.offset, size); } catch { continue; }
    while (size > st.offset && outBytes <= outHigh) {
      // One entry can exceed maxChunk (an image read is several MB): grow the read until it
      // holds a whole line, or the file ends inside an unfinished line.
      let len = Math.min(maxChunk, size - st.offset), buf, last;
      for (;;) {
        buf = Buffer.alloc(len);
        const fd = fs.openSync(p, 'r');
        readAt(fd, buf, len, st.offset);
        fs.closeSync(fd);
        last = buf.lastIndexOf(10);
        if (last >= 0 || len === size - st.offset) break;
        len = Math.min(len * 2, size - st.offset);
      }
      if (last < 0) break; // partial line; wait for the writer to finish it
      out({ t: 'chunk', path: p, offset: st.offset, size: whole, data: buf.subarray(0, last + 1).toString('utf8') });
      st.offset += last + 1;
    }
  }
}

// Pi Session id from the file header (`{"type":"session","id":...}`), read once per file.
const sessionIds = new Map();
function sessionIdOf(p) {
  if (sessionIds.has(p)) return sessionIds.get(p);
  let id;
  try {
    const fd = fs.openSync(p, 'r');
    const buf = Buffer.alloc(4096);
    const n = readAt(fd, buf, buf.length, 0);
    fs.closeSync(fd);
    const nl = buf.subarray(0, n).indexOf(10);
    if (nl < 0) return undefined; // header not complete yet; retry later
    const head = JSON.parse(buf.subarray(0, nl).toString('utf8'));
    if (head?.type === 'session' && typeof head.id === 'string') id = head.id;
  } catch { return undefined; }
  sessionIds.set(p, id);
  return id;
}

// ---- hc-control descriptors and sockets (contract section 1) ----
// One request per connection: write a JSON line, read the first JSON line back.
function controlRequest(socketPath, req, timeoutMs) {
  return new Promise((resolve, reject) => {
    const sock = net.createConnection(socketPath);
    const ts = tracing ? traceNow() : 0;
    let buf = '', done = false;
    const finish = (err, value) => {
      if (done) return;
      done = true; clearTimeout(timer); sock.destroy();
      if (tracing) traceSpan(`control ${req.op}`, 'ipc', ts, { ok: !err });
      err ? reject(err) : resolve(value);
    };
    const timer = setTimeout(() => finish(new Error(`control socket timeout after ${timeoutMs} ms`)), timeoutMs);
    sock.setEncoding('utf8');
    sock.on('connect', () => sock.write(JSON.stringify(req) + '\n'));
    sock.on('data', (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        let msg;
        try { msg = JSON.parse(line); } catch { continue; }
        if (msg?.id === req.id) return finish(null, msg);
      }
    });
    sock.on('error', (e) => finish(e));
    sock.on('close', () => finish(new Error('control socket closed without a reply')));
  });
}
let controlSeq = 0;

function readDescriptors(dir = controlDir) {
  let files = [];
  try { files = fs.readdirSync(dir).filter((f) => f.endsWith('.json')); } catch { return []; }
  const list = [];
  for (const f of files) {
    try {
      const d = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
      if (!/^hc-control\/\d+$/.test(d?.schema) || typeof d.sessionFile !== 'string' || typeof d.nonce !== 'string') continue;
      d.socket = typeof d.socket === 'string' ? d.socket : path.join(dir, `${d.sessionId}.sock`);
      d.sessionFile = sessionPath(d.sessionFile);
      list.push(d);
    } catch {}
  }
  return list;
}
const pidAlive = (pid) => { if (!Number.isInteger(pid)) return true; try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

// Live means: the descriptor's socket answers `status` with the descriptor's nonce and file. A control on another
// protocol is never asked anything: a live process makes it `{ protocol }`, which takes no op (foreign()).
async function probe(d) {
  if (!pidAlive(d.pid)) return null;
  if (d.schema !== CONTROL_PROTOCOL) return { descriptor: d, value: null, protocol: d.schema };
  try {
    const r = await controlRequest(d.socket, { id: `s${++controlSeq}`, op: 'status', ...(cfg.controlStamp ? { expect: cfg.controlStamp } : {}) }, controlStatusMs);
    const v = r?.ok ? r.value : null;
    if (!v || v.nonce !== d.nonce || !v.sessionFile || sessionPath(v.sessionFile) !== d.sessionFile) return null;
    // A new control endpoint (a restart or /reload) can serve other commands: forget the old list.
    if (seenCommands.get(d.sessionFile)?.nonce !== d.nonce) seenCommands.delete(d.sessionFile);
    return { descriptor: d, value: v };
  } catch { return null; }
}
async function liveControls() {
  const res = await Promise.all(readDescriptors().map(probe));
  const map = new Map(); // sessionFile -> { descriptor, value }
  for (const r of res) if (r) map.set(r.descriptor.sessionFile, r);
  return map;
}
// A control that reloads (pi-hc-control endpoint.ts close({ reloading })) leaves its descriptor as
// `state: "reloading"` until its new endpoint opens. While its pid lives, a send for that Session never becomes keys.
// Before the deadline it waits for the new endpoint, in FIFO turns, at most RELOAD_HOLD_MAX at a time; the wait ends
// with a live control or a refusal (`refused`, code control_reloading: nothing was sent). After the deadline it is
// refused at once, until a live descriptor replaces this one or the pid dies (a restart): a Pi hung mid-reload, or one
// reloaded without pi-hc-control, must not get keys. The turn lasts until the caller sends and calls
// `release`, so held sends reach Pi in order.
const RELOAD_HOLD_MAX = 8;
const RELOAD_HOLD_MS = 10000;
const reloadHolds = new Map(); // sessionFile -> { count, tail }
async function liveControlFor(session, holdMs) {
  const file = path.resolve(session);
  // A relaunch holds every send for its Session until the new Pi's control answers (holdForRelaunch). A relaunch lock
  // without a hold here belongs to another agent, or to one that died mid-relaunch: refuse, never type keys.
  const relaunch = relaunchHolds.get(file);
  if (relaunch) return holdForRelaunch(file, relaunch, holdMs);
  if (relaunchLocked(file)) return { refused: RELAUNCHING };
  const fenced = stopFence(file);
  if (fenced) return { refused: fenced };
  return findControl(file);
}
async function findControl(file) {
  // Later sends queue behind held ones, even once the new endpoint answers.
  if (reloadHolds.has(file)) return holdForReload(file, null);
  let reloading = null;
  for (const d of readDescriptors()) if (d.sessionFile === file) {
    if (d.state === 'reloading') { if (pidAlive(d.pid)) reloading = d; continue; }
    const r = await probe(d);
    if (r) return r;
  }
  return reloading ? holdForReload(file, reloading) : null;
}
async function holdForReload(file, d) {
  const hold = reloadHolds.get(file) ?? { count: 0, tail: Promise.resolve(), descriptor: d, since: Date.now() };
  if (hold.count >= RELOAD_HOLD_MAX) return { refused: { code: 'control_reloading', message: `pi-hc-control on this Host is reloading and already holds ${RELOAD_HOLD_MAX} sends for this Session. Send again in a few seconds` } };
  hold.count++;
  reloadHolds.set(file, hold);
  let release;
  const done = new Promise((resolve) => { release = resolve; });
  const turn = hold.tail;
  hold.tail = turn.then(() => done);
  const finish = () => { if (--hold.count === 0 && reloadHolds.get(file) === hold) reloadHolds.delete(file); release(); };
  await turn;
  const target = hold.descriptor.targetStamp?.id ?? null;
  const until = Math.min(Number(hold.descriptor.deadline) || 0, hold.since + RELOAD_HOLD_MS);
  while (Date.now() < until) {
    for (const n of readDescriptors()) {
      if (n.sessionFile !== file || n.state === 'reloading') continue;
      const r = await probe(n);
      if (r && (!target || r.value.stamp?.id === target)) return { ...r, release: finish };
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  finish();
  return { refused: { code: 'control_reloading', message: 'pi-hc-control on this Host began a reload and did not return within 10 s. Restart this Pi Session' } };
}
const controlView = (r) => r?.protocol ? { live: false, protocol: r.protocol } : r ? {
  live: true, idle: !!r.value.idle, compacting: !!r.value.compacting, stamp: r.value.stamp ?? null,
  pending: { steer: r.value.pending?.steer ?? 0, followUp: r.value.pending?.followUp ?? 0 },
  submissions: Array.isArray(r.value.submissions) ? r.value.submissions.map(submissionView) : [],
} : null;
// The endpoint's start: a Session with no file yet has no other age.
const startedOf = (r) => { const at = Date.parse(r.descriptor.startedAt); return at ? { startedAt: at } : {}; };
// The agent relays each submission record whole; the hub reads it (host.ts controlSubmission). A delivered
// submission is in the Session file, so only its text stays here.
function submissionView(s) {
  if (s.state !== 'delivered') return s;
  const { text, truncated, ...v } = s;
  return v;
}

// ---- discovery: agents and layout ----
// Session files under <agentDir>/sessions/** modified within recentMs: Sessions run outside the carrier appear too.
// Stat only; a file's bytes are read when it is new or has grown (track/pump), its header once (sessionIdOf).
const recentMs = cfg.recentMs ?? 4 * 86_400_000;
function recentSessionFiles() {
  const cutoff = Date.now() - recentMs;
  const found = [];
  const walk = (dir, depth) => {
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) { if (depth < 4) walk(p, depth + 1); continue; }
      if (!e.isFile() || !e.name.endsWith('.jsonl')) continue;
      try { if (fs.statSync(p).mtimeMs > cutoff) found.push(sessionPath(p)); } catch {}
    }
  };
  walk(path.join(agentDir, 'sessions'), 0);
  return found;
}
function blankAgent(session, extra) {
  return { session, pane: null, workspace: null, tab: null, name: null, title: null, cwd: null, status: 'unknown', focused: false, ...extra };
}

// The Session file a resume record names: an absolute path as is, a Session id by the file header. Pi names its files
// `<time>_<id>.jsonl`, so an id outside the recent files is found by name; a miss is remembered until the next pass.
const fileById = new Map(); // Session id -> file
function sessionFileFor(ref) {
  if (!ref) return null;
  if (path.isAbsolute(ref)) return sessionPath(ref);
  if (fileById.has(ref)) return fileById.get(ref);
  let found = null;
  const walk = (dir, depth) => {
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (found) return;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) { if (depth < 4) walk(p, depth + 1); }
      else if (e.isFile() && e.name.endsWith(`${ref}.jsonl`) && sessionIdOf(p) === ref) found = p;
    }
  };
  walk(path.join(agentDir, 'sessions'), 0);
  if (found) found = sessionPath(found);
  fileById.set(ref, found);
  return found;
}
/**
 * A target's activity. Pi's own status (OSC 7501) wins when it shows a dialog, which the control cannot see; else the
 * control's activity (pi-hc-control `activity`, or `idle` from older builds); else the 7501 state alone.
 */
function activityOf(status, r) {
  if (status?.app === 'pi' && status.state === 'blocked') return 'blocked';
  const a = r?.value?.activity?.state;
  if (typeof a === 'string') return a;
  if (r?.value) return r.value.idle ? 'idle' : 'working';
  // 7501 `done` (a turn ended) and `error` are idle Pis to the hub.
  return status?.app === 'pi' ? (status.state === 'done' || status.state === 'error' ? 'idle' : status.state) : 'unknown';
}

let lastAgents = [];
let discovering = false, discoverAgain = false;
// After a spawn, a close or a carrier event: list again now (or right after the running pass) so the hub sees it.
function rediscover() { if (discovering) discoverAgain = true; else discover(); }
/**
 * One pass: the carrier's layout, each target's program status, and the live controls. A target is a Pi target when a
 * live control names it (plan D1, first source) or its program reports app=pi (OSC 7501, second source). The Session
 * of a target comes from that control, else from its resume record (OSC 7577; Pi reports it after its first message).
 * Layout on the wire: groups as workspaces, windows as tabs, Pi targets as panes, in the carrier's order.
 */
async function discover() {
  if (discovering) return;
  discovering = true; discoverAgain = false;
  const ts = tracing ? traceNow() : 0;
  try {
    const live = await checkCarrier();
    let agents = [], panes, layout = { workspaces: [] };
    const source = carrier ? 'carrier' : 'mtime';
    const controls = await liveControls();
    fileById.clear();
    for (const [file, r] of controls) if (r.value?.sessionId) fileById.set(r.value.sessionId, file);
    const listedLayout = live ? await carrierCall('layout') : null;
    // A failed layout read is no evidence that targets closed: this pass sends nothing, and the last list stands.
    if (listedLayout && (listedLayout.error || !Array.isArray(listedLayout.value))) {
      out({ t: 'status', state: `carrier layout failed: ${listedLayout.error?.message ?? 'not a list'}`.slice(0, 240), at: Date.now() });
      return;
    }
    if (listedLayout) {
      const groups = listedLayout.value;
      const where = new Map(); // target -> { workspace, tab, name }
      for (const g of groups) for (const w of g.windows || []) for (const t of w.targets || []) where.set(t.id, { workspace: g.id, tab: w.id, name: t.label ?? null });
      await refreshStatuses([...where.keys()]);
      const byControl = new Map(); // target -> Session file
      for (const [file, r] of controls) for (const t of controlTargets(r)) for (const id of where.keys()) if (sameTarget(t, id)) byControl.set(id, file);
      panes = [];
      const piTargets = new Set();
      for (const [id, w] of where) {
        const status = statusCache.get(id) ?? null;
        let file = byControl.get(id);
        if (!file && status?.app !== 'pi') continue;
        piTargets.add(id);
        file ??= sessionFileFor(resumeRef(await resumeOf(id)));
        panes.push({ pane: id, workspace: w.workspace, tab: w.tab, name: w.name, status: status?.state ?? null });
        if (file) agents.push({
          session: file, pane: id, workspace: w.workspace, tab: w.tab, name: w.name, title: null, cwd: null,
          status: activityOf(status, controls.get(file)), focused: false, tokens: {}, source: 'carrier', pi: true,
        });
      }
      layout = { workspaces: groups.map((g) => ({ id: g.id, label: g.label ?? null, tabs: (g.windows || []).map((w) => ({
        id: w.id, label: w.label ?? null, panes: (w.targets || []).map((t) => t.id).filter((t) => piTargets.has(t)),
      })) })) };
    }
    // Control: attach live state; a live Session no target shows still counts (pane null).
    const seen = new Set();
    for (const a of agents) {
      a.session = sessionPath(a.session);
      const r = controls.get(a.session);
      a.control = controlView(r);
      if (r) { seen.add(r.descriptor.sessionFile); Object.assign(a, startedOf(r)); }
    }
    for (const [file, r] of controls) {
      if (seen.has(file)) continue;
      // Pi writes the file only with the first message; the descriptor alone makes the Session present until then.
      agents.push(blankAgent(file, { status: activityOf(null, r), source: 'control', control: controlView(r), ...startedOf(r) }));
    }
    // Recent files no target or control socket shows: copied and listed, with no pane and no live state.
    const listed = new Set(agents.map((a) => a.session));
    for (const file of recentSessionFiles()) if (!listed.has(file)) agents.push(blankAgent(file, { source: 'recent', control: null }));
    for (const a of agents) {
      track(a.session, !!(a.pane || a.control?.live));
      const id = a.control ? controls.get(path.resolve(a.session))?.value?.sessionId : undefined;
      a.sessionId = id || sessionIdOf(a.session);
      try { a.bytes = fs.statSync(a.session).size; } catch {} // lets the hub detect a stalled copy
    }
    lastAgents = agents;
    out({ t: 'agents', at: Date.now(), source, agents, ...(panes ? { panes } : {}), layout });
  } catch (e) {
    out({ t: 'status', state: `discovery failed: ${String(e?.message || e).slice(0, 200)}`, at: Date.now() });
  } finally {
    if (tracing) traceSpan('discover', 'ipc', ts);
    discovering = false;
    if (discoverAgain) { discoverAgain = false; setImmediate(discover); }
  }
}

// ---- write path ----
let watched = new Set();
const liveLast = new Map();
const forceUntil = new Map(); // pane -> time until which the screen streams regardless of status

const errText = (err, stdout, stderr) => String(stderr || stdout || err?.message || err).trim().slice(0, 500);
function ackOf(msg, via, r) {
  out({ t: 'ack', id: msg.id, via, at: Date.now(), ...r });
}
const fail = (msg, via, code, message) => ackOf(msg, via, { ok: false, error: { code, message } });
// The gate is the wire protocol (cfg.controlProtocol, pi-hc-control endpoint.ts SCHEMA). A control of another build
// on the same protocol serves every op; the hub logs the drift. A control on another protocol gets no op, and no keys
// either: the refusal carries its protocol, and the hub words the one step (build.ts controlProtocolSkew).
function foreign(msg, r) {
  if (!r.protocol) return false;
  ackOf(msg, 'control', { ok: false, error: { code: 'version_skew', message: `pi-hc-control speaks ${r.protocol}`, protocol: r.protocol } });
  return true;
}
// A control that names this protocol but does not know one of its ops is a protocol fault too: the same refusal.
const refusalOf = (rep, r, op) => rep.error?.code === 'unknown_op'
  ? { code: 'version_skew', message: `pi-hc-control lacks the ${op} op`, protocol: r.descriptor.schema, unknownOp: op }
  : rep.error || { code: 'control_error', message: 'control refused' };

/**
 * Exact target<->Session binding, proven at use time (plan D1), never inferred from a target id alone: a live control
 * of this Session names the target, or the target's program reports app=pi and its resume record names this Session.
 * Returns { pane, status, control? } | { error: [code, message] }.
 */
async function bindingOf(file, pane) {
  // A target a Pi once reported may be gone, or run something else now: that is an identity break, never a transient.
  const t = await carrierCall('target', pane);
  if (t.error) return { error: t.error.code === 'not_found' ? ['binding_changed', 'the pane is gone'] : [t.error.code, t.error.message] };
  if (!t.value?.exists) return { error: ['binding_changed', 'the pane is gone'] };
  const st = await carrierCall('programStatus', pane);
  if (st.error) return { error: st.error.code === 'not_found' ? ['binding_changed', 'the pane is gone'] : [st.error.code, st.error.message] };
  // Null is unknown (Pi has not reported itself yet), not "no Pi"; another app is a break.
  const status = st.value ?? null;
  if (status && status.app !== 'pi') return { error: ['binding_changed', 'the pane runs another program'] };
  for (const d of readDescriptors()) {
    if (d.sessionFile !== file || d.state === 'reloading') continue;
    const r = await probe(d);
    if (!r?.value || !controlTargets(r).some((t) => sameTarget(t, pane))) continue;
    if (status?.app === 'pi') return { pane, status, control: r };
    // No program status: the control's Pi must be the pane's foreground process.
    const pr = await carrierCall('process', pane);
    if (!pr.error && Number.isInteger(d.pid) && pr.value?.foreground?.pid === d.pid) return { pane, status, control: r };
  }
  if (status?.app === 'pi') {
    resumeCache.delete(pane);
    const rec = await resumeOf(pane);
    if (sessionFileFor(resumeRef(rec)) === file && await recordOwnsPane(rec, pane)) return { pane, status };
  }
  return { error: ['binding_changed', 'pane Session binding changed'] };
}
/**
 * A resume record proves a binding only while its owner is the pane's foreground process: an exited Pi leaves its
 * record behind, and a new Pi in the same block has not written one yet. Fails closed without the seam's check.
 */
async function recordOwnsPane(rec, pane) {
  if (!rec || typeof seam?.resumeOwnsForeground !== 'function') return false;
  const pr = await carrierCall('process', pane);
  return !pr.error && seam.resumeOwnsForeground(rec, pr.value);
}
async function boundPane(msg) {
  if (!carrier) return { error: ['no_route', 'no live control socket and no terminal carrier on this host'] };
  const file = path.resolve(msg.session);
  const pane = msg.pane || lastAgents.find((a) => path.resolve(a.session) === file && a.pane)?.pane;
  if (!pane) return { error: ['no_route', 'no live control socket and no pane for this Session'] };
  return bindingOf(file, pane);
}
// A Session that has no file yet (Pi writes it with the first message) cannot be bound by path. Its pane can: the
// ledger says this agent made the pane for `expectSession`, and the pane must not report another Session.
async function spawnedBinding(msg) {
  if (!msg.pane || !spawnedPane(msg.expectSession, msg.pane)) return { error: ['no_route', 'no Session file and no pane made for this Session'] };
  if (!carrier) return { error: ['no_route', 'no terminal carrier on this host'] };
  const t = await carrierCall('target', msg.pane);
  if (t.error) return { error: [t.error.code, t.error.message] };
  if (!t.value?.exists) return { error: ['binding_changed', 'the pane is gone'] };
  const st = await carrierCall('programStatus', msg.pane);
  resumeCache.delete(msg.pane);
  // A record its owner does not hold any more names an exited Pi: it says nothing about this pane now.
  const rec = await resumeOf(msg.pane);
  const ref = await recordOwnsPane(rec, msg.pane) ? resumeRef(rec) : null;
  if (ref && ref !== msg.expectSession && sessionIdOf(sessionFileFor(ref) ?? '') !== msg.expectSession) return { error: ['binding_changed', 'pane Session binding changed'] };
  return { pane: msg.pane, status: st.value ?? null };
}

async function viaControl(msg, req, r) {
  r ??= await liveControlFor(msg.session, msg.holdMs);
  if (!r) return false;
  if (r.refused) { fail(msg, 'control', r.refused.code, r.refused.message); return true; }
  try { return await sendViaControl(msg, req, r); } finally { r.release?.(); }
}
async function sendViaControl(msg, req, r) {
  if (foreign(msg, r)) return true;
  try {
    const rep = await controlRequest(r.descriptor.socket, { id: `c${++controlSeq}`, ...req }, controlSubmitMs);
    if (rep.ok) ackOf(msg, 'control', {
      ok: true, evidence: rep.evidence, entryId: rep.entryId, submission: rep.submission,
      ...(Array.isArray(rep.submissions) ? { submissions: rep.submissions.map(submissionView) } : {}),
    });
    else ackOf(msg, 'control', { ok: false, error: refusalOf(rep, r, req.op) });
  } catch (e) {
    // The socket was live a moment ago; the input may or may not have landed. Never retry through keys.
    fail(msg, 'control', 'control_unconfirmed', String(e.message || e));
  }
  return true;
}

// A typed slash command reaches Pi only as a command: through a live control that serves commands, or, with no live
// control, as keys in the bound pane, where Pi's TUI runs it. It never goes through the control's submit, which
// would record the command as a user message (packages/pi-hc-control README, Slash commands). This is the one
// place that chooses, at the moment of sending, so no caller acts on an older answer about the control.
async function viaCommandControl(msg, req, typed) {
  const r = msg.session ? await liveControlFor(msg.session, msg.holdMs) : null;
  if (!r && typed) return commandKeys(msg, typed);
  if (!r) return fail(msg, 'control', 'no_control', req.op === 'commands'
    ? 'This Session has no live control socket, so AmPi cannot list slash commands; Enter types a command into the Pi pane'
    : 'This Session has no live control socket, so AmPi cannot run slash commands; use the Pi pane');
  if (r.refused) return fail(msg, 'control', r.refused.code, r.refused.message);
  try { await commandViaControl(msg, req, r); } finally { r.release?.(); }
}
async function commandViaControl(msg, req, r) {
  if (foreign(msg, r)) return;
  try {
    const rep = await controlRequest(r.descriptor.socket, { id: `c${++controlSeq}`, ...req }, controlSubmitMs);
    if (rep.ok) {
      const { id: _id, ok: _ok, ...result } = rep;
      if (req.op === 'commands' && Array.isArray(result.value?.commands))
        seenCommands.set(r.descriptor.sessionFile, { nonce: r.descriptor.nonce, names: new Set(result.value.commands.filter((c) => c?.supported !== false).map((c) => c?.name)) });
      ackOf(msg, 'control', { ok: true, ...result });
    } else ackOf(msg, 'control', { ok: false, error: refusalOf(rep, r, req.op) });
  } catch (e) {
    // A command may have run; the outcome is unknown, so it is never retried here.
    fail(msg, 'control', 'control_unconfirmed', String(e.message || e));
  }
}
// Pi 1.4.0's 24 built-in slash commands (core/slash-commands.js; not exported), split as pi-hc-control splits them,
// so one table decides with a control and without one. A test keeps both lists equal to pi-hc-control's.
// PI_BUILTINS: pi-hc-control's BUILTINS, which keys may type. PANE_ONLY: names the owner runs in the Pi pane.
const PI_BUILTINS = ['model', 'thinking', 'name', 'compact'];
const PANE_ONLY = ['settings', 'tree', 'scoped-models', 'export', 'import', 'share', 'bug', 'copy', 'session',
  'changelog', 'hotkeys', 'fork', 'clone', 'trust', 'login', 'logout', 'new', 'resume', 'reload', 'quit'];
// sessionFile -> { nonce, names }: the commands its control endpoint `nonce` listed as supported. probe() forgets it
// when the endpoint changes.
const seenCommands = new Map();

/**
 * Types a slash command into the Session's pane, where Pi's TUI runs it: only a name the control would run, and
 * always with Enter, because Alt+Enter while streaming queues the text as a message. Keys carry no receipt.
 */
function commandKeys(msg, typed) {
  if (PANE_ONLY.includes(msg.name)) return fail(msg, 'keys', 'unsupported_command', `/${msg.name} works only in the Pi pane.`);
  if (!PI_BUILTINS.includes(msg.name) && !seenCommands.get(path.resolve(msg.session))?.names.has(msg.name))
    return fail(msg, 'keys', 'unknown_command', `Pi has no /${msg.name} command that AmPi can type without a control socket`);
  return viaKeys(msg, typed, 'steer', { disposition: 'dispatched', evidence: 'sent' }, true);
}

/**
 * True when the screen shows Pi's editor empty. pi-tui's Editor draws its text between two full-width borders; an
 * empty editor leaves one blank line between them. The bottom border is the last border on the screen and is a pure
 * rule. While Pi works, the top border holds its status (`── ⠋ Working… ───`). A scroll label (`↑ 2 more`) means
 * hidden lines. Any other shape counts as not empty. Derived from pi-tui and pi-coding-agent CustomEditor source,
 * not from a recorded carrier screen: provisional.
 */
function editorEmpty(stdout) {
  let text = stdout;
  try { const j = JSON.parse(stdout); text = j.result?.text ?? j.result?.output ?? stdout; } catch {}
  const lines = String(text).split('\n').map((line) => line.trim());
  const border = (line) => line.length >= 8 && /^─{2}.*─{2}$/.test(line);
  const bottom = lines.findLastIndex(border);
  if (bottom < 2 || !/^─+$/.test(lines[bottom])) return false;
  const top = lines[bottom - 2];
  return lines[bottom - 1] === '' && border(top) && !/\bmore\b/.test(top);
}

function slashCommand(msg) {
  const req = { op: 'command', name: msg.name };
  for (const k of ['args', 'key', 'abort', 'deliverAs']) if (msg[k] !== undefined) req[k] = msg[k];
  return viaCommandControl(msg, req, `/${msg.name}${msg.args ? ` ${msg.args}` : ''}`);
}

const MESSAGE_NEEDS_CONTROL = 'Pi would run this as a command; no live control to send it as text';

async function submit(msg) {
  const images = Array.isArray(msg.images) && msg.images.length ? msg.images : null;
  if (typeof msg.text !== 'string' || (!msg.text && !images)) return fail(msg, null, 'bad_request', 'text required');
  const deliverAs = msg.deliverAs === 'followUp' ? 'followUp' : 'steer';
  // Keys cannot carry an image: never send the text without its images.
  if (images) {
    const r = msg.session ? await liveControlFor(msg.session, msg.holdMs) : null;
    if (!r) return fail(msg, 'control', 'no_control', 'This Session has no live control socket, so AmPi cannot send images; paste them in the Pi pane');
    return void await viaControl(msg, { op: 'submit', text: msg.text, deliverAs, images: images.map(({ data, mimeType }) => ({ data, mimeType })) }, r);
  }
  if (msg.session && await viaControl(msg, { op: 'submit', text: msg.text, deliverAs })) return;
  return viaKeys(msg, msg.text, deliverAs, { evidence: 'sent' });
}

/**
 * The one keys path: types `text` into the Session's bound pane. Enter starts or steers a turn; a follow-up while
 * busy queues it. Pi's editor sends its whole text on Enter, and runs it as a command when it starts with `/`. So the
 * keys go only into an editor the pane shows empty (Pi's alternate-screen page, read through the carrier), and slash
 * text goes only as a `command`: keys cannot send it as a message. The owner can type into the pane between the read
 * and the keys; nothing here can close that window.
 */
async function viaKeys(msg, text, deliverAs, ack, command = false) {
  if (!command && text.trim().startsWith('/')) return fail(msg, 'keys', 'needs_control', MESSAGE_NEEDS_CONTROL);
  const b = msg.session ? await boundPane(msg) : await spawnedBinding(msg);
  if (b.error) return fail(msg, 'keys', ...b.error);
  // A blocked Pi shows a dialog; typed text would answer it instead of reaching the editor.
  if (b.status?.state === 'blocked') return fail(msg, 'keys', 'agent_blocked', 'agent is waiting on a dialog in its pane');
  const screen = await carrierCall('screen', b.pane);
  if (screen.error) return fail(msg, 'keys', 'keys_failed', `${screen.error.code}: ${screen.error.message}`);
  if (!screen.value?.alternate || !editorEmpty(screen.value.text)) return fail(msg, 'keys', 'editor_not_empty', "The Pi pane's input box is not empty, or AmPi cannot read it; clear it in the Pi pane or send from there");
  if (command) forceUntil.set(b.pane, Date.now() + 15000);
  const busy = b.status?.state === 'working';
  // Type into the editor, then queue it as a follow-up while busy; otherwise Enter steers or starts a turn.
  let r = await carrierCall('type', b.pane, text);
  if (!r.error) r = await carrierCall('keys', b.pane, deliverAs === 'followUp' && busy ? keys.followUp : ['enter']);
  if (r.error) return fail(msg, 'keys', 'keys_failed', `${r.error.code}: ${r.error.message}`);
  ackOf(msg, 'keys', { ok: true, ...ack });
}

async function abort(msg) {
  // A stop during a relaunch would reach the new Pi after it starts; there is no turn to stop until then.
  const file = typeof msg.session === 'string' && msg.session ? path.resolve(msg.session) : null;
  if (file && (relaunchHolds.has(file) || relaunchLocked(file))) return fail(msg, 'control', RELAUNCHING.code, 'Pi is relaunching in its pane; there is no turn to stop until it is back');
  if (await viaControl(msg, { op: 'abort' })) return;
  const b = await boundPane(msg);
  if (b.error) return fail(msg, 'keys', ...b.error);
  // Esc in an idle Pi editor acts on the draft or opens navigation; nothing to interrupt, so send nothing.
  if (b.status?.state !== 'working' && b.status?.state !== 'blocked') return ackOf(msg, 'keys', { ok: true, evidence: 'idle' });
  const r = await carrierCall('keys', b.pane, keys.interrupt);
  if (r.error) return fail(msg, 'keys', 'keys_failed', `${r.error.code}: ${r.error.message}`);
  ackOf(msg, 'keys', { ok: true, evidence: 'sent' });
}

async function screen(msg) {
  const b = await boundPane(msg);
  if (b.error) return fail(msg, 'keys', ...b.error);
  forceUntil.set(b.pane, Date.now() + (msg.ms || 0));
  liveTail();
  ackOf(msg, 'keys', { ok: true });
}
// ---- Carrier targets: create and close Pi agents (contract section 5). The carrier owns targets; we only ask. ----
const targetLabel = (name) => String(name || '').trim().replace(/[\u0000-\u001f]+/g, ' ').slice(0, 64) || `pi-${Math.random().toString(36).slice(2, 8)}`;
// Carrier refusals given before anything ran in the target; every other failure after the target exists proves nothing.
const START_REFUSALS = ['no_route', 'not_found', 'busy', 'refused'];
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9-]{7,63}$/;

// Spawn ledger: one file per requestId, claimed atomically before the create and updated before each later carrier
// step, so a repeated or concurrent request never creates twice.
const spawnDir = path.join(controlDir, 'spawns');
const ledgerFile = (requestId) => path.join(spawnDir, `${requestId}.json`);
function readLedger(requestId) {
  // A claim being written reads as empty: that is still `splitting`.
  try { return JSON.parse(fs.readFileSync(ledgerFile(requestId), 'utf8')); } catch (e) { return e.code === 'ENOENT' ? null : { state: 'splitting' }; }
}
/** Creates the ledger file only if absent. False: another request holds this requestId. */
function claimLedger(requestId, record) {
  fs.mkdirSync(spawnDir, { recursive: true, mode: 0o700 });
  let fd;
  try { fd = fs.openSync(ledgerFile(requestId), 'wx', 0o600); } catch (e) { if (e.code === 'EEXIST') return false; throw e; }
  try { fs.writeSync(fd, JSON.stringify({ ...record, at: Date.now() })); } finally { fs.closeSync(fd); }
  return true;
}
function writeLedger(requestId, record) {
  const file = ledgerFile(requestId), tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ ...record, at: Date.now() }), { mode: 0o600 });
  fs.renameSync(tmp, file);
}
// The answer an existing ledger gives; nothing in the carrier runs again.
function ledgerAck(msg, l) {
  const base = { ...(l.pane ? { pane: l.pane } : {}), name: l.name, repeat: true };
  if (l.state === 'refused') return ackOf(msg, 'carrier', { ok: false, ...base, error: l.error || { code: 'refused', message: 'the carrier refused the request' } });
  if (!l.pane) return fail(msg, 'carrier', 'outcome_unknown', 'an earlier attempt with this requestId may have made a pane; check the carrier before trying again');
  ackOf(msg, 'carrier', { ok: true, evidence: l.state === 'started' ? 'started' : 'unknown', ...base, ...(l.submitted ? { submitted: l.submitted } : {}) });
}
// A pane this agent created for `sessionId`, per its ledger (the hub uses the Session id as the requestId).
const spawnedPane = (sessionId, pane) => {
  if (typeof sessionId !== 'string' || !ID_RE.test(sessionId)) return false;
  const l = readLedger(sessionId);
  return !!l && l.sessionId === sessionId && l.pane === pane;
};
/** `argv` as one shell command line: plain words as they are, others single-quoted. */
const PLAIN_ARG = /^[A-Za-z0-9_./:@%+=,-]+$/;
const shellLine = (argv) => argv.map((a) => PLAIN_ARG.test(a) ? a : `'${String(a).replace(/'/g, `'\\''`)}'`).join(' ');
// Rex starts each new block's shell through login(1): HOME is reset to the account's home, and a split inherits none
// of the session's environment. So a new target gets this Host's Pi environment through create's env, and the start
// line names a non-default agent dir itself (as PTB's rex adapter forwards its env). The carrier may store env values
// in plain text: names or values that look like credentials are never forwarded.
const loginHome = (() => { try { return os.userInfo().homedir || null; } catch { return null; } })();
const customAgentDir = !loginHome || path.resolve(agentDir) !== path.join(loginHome, '.pi', 'agent');
const FORWARDED_ENV = /^(?:PI_[A-Z0-9_]+|HTTPS?_PROXY|WSS_PROXY|ALL_PROXY|NO_PROXY|https?_proxy|wss_proxy|all_proxy|no_proxy)$/;
const SECRET_NAME = /KEY|TOKEN|SECRET|PASS|AUTH|CRED|COOKIE/i;
function spawnEnv() {
  const env = {};
  for (const [k, v] of Object.entries(process.env))
    if (FORWARDED_ENV.test(k) && typeof v === 'string' && v && !v.includes('\0') && !SECRET_NAME.test(k) && !/:\/\/[^/\s]*@/.test(v)) env[k] = v;
  delete env.PI_CODING_AGENT_DIR;
  if (customAgentDir) env.PI_CODING_AGENT_DIR = path.resolve(agentDir);
  if (process.env.HOME && loginHome && path.resolve(process.env.HOME) !== path.resolve(loginHome)) env.HOME = process.env.HOME;
  if (process.env.ZDOTDIR) env.ZDOTDIR = process.env.ZDOTDIR;
  return env;
}
/** The shell line that starts Pi: it does not depend on the shell's HOME for the agent dir. */
const piLine = (args) => `${customAgentDir ? `PI_CODING_AGENT_DIR=${shellLine([path.resolve(agentDir)])} ` : ''}${shellLine(['pi', ...args])}`;
const startCommand = (file) => piLine(['--session', file]);
const piReady = (s) => s?.app === 'pi' && (s.state === 'idle' || s.state === 'done');

/**
 * Starts `pi <piArgs>` in `pane`'s shell (plan D3): waits up to `readyMs` until the shell owns the foreground (a new
 * target's shell, or one whose Pi just exited), types the command line, then waits for Pi's own status (OSC 7501
 * app=pi, idle) for agentStartMs. Returns {} when Pi reported ready | { error, ran } where `ran` says the line was typed.
 */
async function startInPane(pane, piArgs, readyMs) {
  let owns = false;
  for (const until = Date.now() + readyMs; ;) {
    const p = await carrierCall('process', pane);
    if (p.error) return { error: p.error, ran: false };
    if ((owns = p.value?.shellOwnsForeground === true) || Date.now() >= until) break;
    await sleep(200);
  }
  if (!owns) return { error: { code: 'busy', message: `the pane's shell did not own the terminal within ${Math.round(readyMs / 1000)} s` }, ran: false };
  const run = await carrierCall('runLine', pane, piLine(piArgs));
  if (run.error) return { error: run.error, ran: !START_REFUSALS.includes(run.error.code) };
  const ready = await waitStatus(pane, piReady, agentStartMs);
  return ready ? {} : { error: { code: 'not_ready', message: `Pi did not report itself ready in the pane within ${Math.round(agentStartMs / 1000)} s` }, ran: true };
}

/** A live control for the Session `sessionId` or the file `file`, waiting up to `ms` for it to appear. */
async function controlForSession(sessionId, file, ms) {
  let found = null;
  await waitFor(async () => {
    for (const d of readDescriptors()) {
      if (d.state === 'reloading' || (file ? d.sessionFile !== path.resolve(file) : d.sessionId !== sessionId)) continue;
      if ((found = await probe(d))?.value) return true;
    }
    found = null;
    return false;
  }, ms);
  return found;
}

async function spawnAgent(msg) {
  if (typeof msg.cwd !== 'string' || !msg.cwd) return fail(msg, 'carrier', 'bad_request', 'cwd required');
  if (typeof msg.requestId !== 'string' || !ID_RE.test(msg.requestId)) return fail(msg, 'carrier', 'bad_request', 'requestId must be a UUID');
  // A new Session gets its id before Pi starts; a resume names the exact Session file (as PTB's exact resume does).
  const resume = msg.resume;
  if (resume !== undefined) {
    if (typeof resume !== 'string' || !path.isAbsolute(resume) || !resume.endsWith('.jsonl') || !fs.existsSync(resume)) return fail(msg, 'carrier', 'bad_request', 'resume must be an existing Session file');
  } else if (typeof msg.sessionId !== 'string' || !ID_RE.test(msg.sessionId)) return fail(msg, 'carrier', 'bad_request', 'sessionId must be a UUID');
  if (msg.beside !== undefined && (typeof msg.beside !== 'string' || !msg.beside)) return fail(msg, 'carrier', 'bad_request', 'beside must be a pane id');
  if (msg.prompt !== undefined && typeof msg.prompt !== 'string') return fail(msg, 'carrier', 'bad_request', 'prompt must be text');
  const direction = msg.direction === undefined ? 'right' : msg.direction;
  if (direction !== 'right' && direction !== 'down') return fail(msg, 'carrier', 'bad_request', 'direction must be right or down');
  const { requestId, sessionId } = msg;
  const prior = readLedger(requestId);
  if (prior) return ledgerAck(msg, prior);
  // One live Pi per Session file: a resume makes nothing while any live process holds the file.
  if (resume) {
    const held = await heldRefusal(resume);
    if (held) return fail(msg, 'carrier', ...held);
  }
  if (!carrier) return fail(msg, 'carrier', 'no_route', 'no terminal carrier on this host');
  if (!await checkCarrier()) return fail(msg, 'carrier', 'carrier_unavailable', 'the terminal carrier on this host does not answer');
  const name = targetLabel(msg.name);
  const record = { requestId, ...(resume ? { resume } : { sessionId }), name, cwd: msg.cwd };
  if (!claimLedger(requestId, { ...record, state: 'splitting' })) return ledgerAck(msg, readLedger(requestId) || { state: 'splitting' });
  // A create that fails ambiguously may still have made a target: the ledger stays `splitting`.
  const groupLabel = typeof msg.label === 'string' && msg.label ? msg.label : path.basename(msg.cwd);
  const r = await carrierCall('create', msg.beside
    ? { beside: msg.beside, direction, cwd: msg.cwd, env: spawnEnv(), label: name, focus: false }
    : { cwd: msg.cwd, env: spawnEnv(), label: groupLabel, focus: false });
  const pane = r.error || typeof r.value !== 'string' || !r.value ? null : r.value;
  if (!pane) {
    if (r.error && !AMBIGUOUS.has(r.error.code)) { writeLedger(requestId, { ...record, state: 'refused', error: r.error }); return fail(msg, 'carrier', r.error.code, r.error.message); }
    return fail(msg, 'carrier', 'outcome_unknown', `the carrier may have made a pane (${r.error ? r.error.message : 'no target id in its reply'}); check it before trying again`);
  }
  writeLedger(requestId, { ...record, pane, state: 'pane' });
  rediscover();
  let warning;
  // Naming failure cannot discard a created target or authorize another create.
  const labelled = await carrierCall('label', pane, name);
  if (labelled.error) warning = `pane not named: ${labelled.error.code}: ${labelled.error.message}`.slice(0, 300);
  // The Session id is bound before anything runs: Pi creates the Session with exactly this id.
  const piArgs = resume ? ['--session', resume] : ['--session-id', sessionId];
  const start = await startInPane(pane, piArgs, shellReadyMs);
  rediscover();
  const base = { pane, name, ...(warning ? { warning } : {}) };
  if (start.error && !start.ran) {
    writeLedger(requestId, { ...record, pane, state: 'refused', error: start.error });
    return ackOf(msg, 'carrier', { ok: false, ...base, error: start.error });
  }
  // A readiness timeout can follow a successful start: say so, and never retry.
  const state = start.error ? 'unknown' : 'started';
  // Pi writes its Session file only once there is a message, so the first prompt goes with the spawn: through the new
  // Pi's control when it answers (plan D3), else typed into this pane (just made, and in the ledger), whose Pi reported
  // itself ready. Typing into a pane whose start is unproven could land in a shell: then the prompt is not sent.
  let submitted;
  if (msg.prompt && msg.prompt.trim()) {
    if (state !== 'started') submitted = { error: { code: 'not_started', message: 'Pi was not confirmed ready in the pane; the prompt was not sent' } };
    else {
      const ctl = await controlForSession(sessionId, resume, spawnControlMs);
      if (ctl && !ctl.protocol) {
        try {
          const rep = await controlRequest(ctl.descriptor.socket, { id: `c${++controlSeq}`, op: 'submit', text: msg.prompt, deliverAs: 'steer' }, controlSubmitMs);
          submitted = rep.ok ? { via: 'control', evidence: rep.evidence, ...(rep.submission ? { submission: rep.submission } : {}) } : { error: refusalOf(rep, ctl, 'submit') };
        } catch (e) { submitted = { error: { code: 'control_unconfirmed', message: String(e.message || e).slice(0, 300) } }; }
      } else if (msg.prompt.trim().startsWith('/')) submitted = { error: { code: 'needs_control', message: MESSAGE_NEEDS_CONTROL } };
      else {
        let typed = await carrierCall('type', pane, msg.prompt);
        if (!typed.error) typed = await carrierCall('keys', pane, ['enter']);
        submitted = typed.error ? { error: { code: 'keys_failed', message: `${typed.error.code}: ${typed.error.message}` } } : { via: 'keys', evidence: 'sent' };
      }
    }
  }
  writeLedger(requestId, { ...record, pane, state, ...(submitted ? { submitted } : {}) });
  ackOf(msg, 'carrier', { ok: true, evidence: state, ...base, ...(submitted ? { submitted } : {}), ...(start.error ? { fact: `${start.error.code}: ${start.error.message}`.slice(0, 300) } : {}) });
}

async function closePane(msg) {
  if (!(typeof msg.session === 'string' && msg.session) && !msg.expectSession || typeof msg.pane !== 'string' || !msg.pane) return fail(msg, 'carrier', 'bad_request', 'session (or expectSession) and pane required');
  // Any pane closes, as in the carrier itself: a Team tracks its own members' exits.
  if (!carrier) return fail(msg, 'carrier', 'no_route', 'no terminal carrier on this host');
  if (!await checkCarrier()) return fail(msg, 'carrier', 'carrier_unavailable', 'the terminal carrier on this host does not answer');
  // Ordered target -> layout -> binding -> close. A change between the binding and the close is not excluded.
  const got = await carrierCall('target', msg.pane);
  if (got.error) return fail(msg, 'carrier', got.error.code, got.error.message);
  if (!got.value?.exists) return fail(msg, 'carrier', 'pane_moved', 'the pane is gone');
  const group = got.value.group;
  const listed = await carrierCall('layout');
  if (listed.error) return fail(msg, 'carrier', listed.error.code, listed.error.message);
  const g = (listed.value || []).find((x) => x.id === group);
  const count = g ? g.windows.reduce((n, w) => n + (w.targets?.length ?? 0), 0) : 0;
  // Closing the last pane of a group empties it: only after the owner confirmed it.
  if (count <= 1 && msg.lastPane !== true)
    return fail(msg, 'carrier', 'final_pane', `pane ${msg.pane} is the last pane in ${g?.label || group || 'its group'}; closing it empties the group`);
  // A new agent with no Session file yet is bound through the spawn ledger, as for submit.
  const b = msg.session ? await boundPane(msg) : await spawnedBinding(msg);
  if (b.error) return b.error[0] === 'binding_changed' ? fail(msg, 'carrier', 'pane_moved', 'the pane no longer shows this Session') : fail(msg, 'carrier', ...b.error);
  const closed = await carrierCall('close', msg.pane);
  rediscover();
  if (closed.error) return fail(msg, 'carrier', closed.error.code, closed.error.message);
  ackOf(msg, 'carrier', { ok: true, evidence: 'closed' });
}

// ---- Relaunch (contract section 5): stop Pi in its pane, then start it on the same Session file in that pane ----
// One writer per Session file. A lock file per Session, created with `wx`, holds the run's progress and its writer
// (this agent's pid, process start time and boot nonce). A second request for the Session, under any requestId, is
// refused `relaunching` while that writer lives. After the writer died, one request takes the lock over (a marker
// directory named for the dead writer) and continues from the recorded step; it never signals a recorded pid again
// and never starts Pi twice. A run that got as far as the stop leaves an answer per requestId, which answers repeats.
// A refusal before the stop leaves none: the owner may retry the same request with `force`.
const relaunchDir = path.join(controlDir, 'relaunches');
const agentNonce = crypto.randomUUID();
const relaunchRuns = new Map(); // requestId -> Promise<result>: a retry joins the running relaunch
const relaunchActive = new Set(); // Session files this agent relaunches now
const relaunchHolds = new Map(); // sessionFile -> the hold for sends while Pi restarts
const RELAUNCHING = { code: 'relaunching', message: 'Pi is relaunching in its pane; send again when it is back' };
const lockFile = (file) => path.join(relaunchDir, `${crypto.createHash('sha256').update(file).digest('hex').slice(0, 32)}.lock`);
const answerFile = (requestId) => path.join(relaunchDir, `${requestId}.json`);
const relaunchLocked = (file) => fs.existsSync(lockFile(file));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// A file being written reads as `{}`: a held lock with no known writer.
function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return e.code === 'ENOENT' ? null : {}; }
}
function writeJson(file, value) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ ...value, at: Date.now() }), { mode: 0o600 });
  fs.renameSync(tmp, file);
}
/**
 * One `ps` column of a process (`lstart`, `args`); null when it is gone. `cLocale` prints dates in the C locale, for a
 * value that is parsed: a Host with a non-English LC_TIME prints `lstart` in a form `Date.parse` cannot read.
 */
function psField(pid, field, { cLocale = false } = {}) {
  const opts = { timeout: 3000, ...(cLocale ? { env: { ...process.env, LC_ALL: 'C' } } : {}) };
  return new Promise((resolve) => cp.execFile('ps', ['-ww', '-o', `${field}=`, '-p', String(pid)], opts, (err, stdout) => resolve(err ? null : String(stdout).trim() || null)));
}
let selfStart;
const writerId = async () => ({ pid: process.pid, nonce: agentNonce, start: selfStart ??= await psField(process.pid, 'lstart') });
/** The recorded process still runs: its pid lives and started at the recorded time (a pid can be reused). */
async function sameProcess(pid, start) {
  if (!Number.isInteger(pid) || !pidAlive(pid)) return false;
  return !start || await psField(pid, 'lstart') === start;
}
const liveDescriptorFor = (file) => readDescriptors().some((d) => d.sessionFile === file && Number.isInteger(d.pid) && pidAlive(d.pid));

// The hc-control dirs a holder can publish in: this agent's and the default agent dir's. A Pi started with another
// agent dir (a Rex overlay) publishes elsewhere, and a hub on the default dir reads it; the reverse holds too.
const holderControlDirs = () => [...new Set([controlDir, path.join(os.homedir(), '.pi/agent', 'hc-control')].map((d) => path.resolve(d)))];
const realFile = (p) => { const abs = path.resolve(p); return realOf(abs) ?? abs; };
/**
 * The descriptor's pid is still the process that wrote it: alive, and started no later than the descriptor
 * (`startedAt`; a control reload rewrites it later, never earlier). A reused pid started after it. When either time is
 * unreadable, a live pid counts: a false refusal is safer than a second writer.
 */
async function descriptorPidLive(d) {
  if (!Number.isInteger(d.pid) || !pidAlive(d.pid)) return false;
  const wrote = typeof d.startedAt === 'number' ? d.startedAt : Date.parse(String(d.startedAt ?? ''));
  const began = Date.parse(String(await psField(d.pid, 'lstart', { cLocale: true }) ?? ''));
  return !Number.isFinite(wrote) || !Number.isFinite(began) || began <= wrote + 2000;
}
/**
 * The live Pis other than `exceptPid` that hold Session `file`: a live control descriptor naming it in any known
 * control dir, whatever carrier runs that Pi. This is the only signal. A Pi without a live pi-hc-control endpoint, or
 * one that publishes in another dir, is not seen: Pi rewrites its process title, so neither ps, KERN_PROCARGS2 nor
 * /proc/<pid>/cmdline names its Session file.
 */
async function sessionHolders(file, exceptPid) {
  const real = realFile(file), holders = [];
  for (const dir of holderControlDirs())
    for (const d of readDescriptors(dir)) {
      if (d.pid === exceptPid || d.pid === process.pid || holders.some((h) => h.pid === d.pid) || realFile(d.sessionFile) !== real) continue;
      if (!await descriptorPidLive(d)) continue;
      const targets = (Array.isArray(d.carrierTargets) ? d.carrierTargets : [])
        .filter((t) => t && typeof t.target === 'string').map((t) => `${typeof t.carrier === 'string' ? `${t.carrier} ` : ''}${t.target}`.slice(0, 80));
      holders.push({ pid: d.pid, dir, targets: targets.slice(0, 3) });
    }
  return holders;
}
/** The refusal for a held Session file, naming its holder; null when no live control holds it. */
async function heldRefusal(file, exceptPid) {
  const holders = await sessionHolders(file, exceptPid);
  const first = holders[0];
  if (!first) return null;
  const where = first.targets.length ? `runs in ${first.targets.join(', ')}; ` : '';
  const more = holders.length > 1 ? ` and ${holders.length - 1} more` : '';
  return ['already_running', `Another live Pi holds this Session file (pid ${first.pid}; ${where}its control is in ${first.dir}${more}); AmPi started nothing. Act on it where it runs, or stop it first`];
}

/** The Session's relaunch lock, or the reason it is not this request's. Resumes a lock whose writer died. */
async function claimRelaunch(msg, file) {
  fs.mkdirSync(relaunchDir, { recursive: true, mode: 0o700 });
  const lock = lockFile(file), me = await writerId();
  for (let tries = 0; tries < 3; tries++) {
    const answer = readJson(answerFile(msg.requestId));
    if (answer?.result) return { answer };
    const record = { requestId: msg.requestId, session: file, pane: msg.pane, writer: me, state: 'checking' };
    try {
      const fd = fs.openSync(lock, 'wx', 0o600);
      try { fs.writeSync(fd, JSON.stringify({ ...record, at: Date.now() })); } finally { fs.closeSync(fd); }
      return { record };
    } catch (e) { if (e.code !== 'EEXIST') throw e; }
    const held = readJson(lock);
    if (!held) continue; // released meanwhile
    const w = held.writer;
    if (!w?.nonce) return { refused: RELAUNCHING };
    if (w.nonce !== agentNonce) {
      if (await sameProcess(w.pid, w.start)) return { refused: RELAUNCHING };
      // The writer died. One request per dead writer takes over: the marker's mkdir is atomic.
      try { fs.mkdirSync(`${lock}.taken.${w.nonce}`, { mode: 0o700 }); } catch { return { refused: RELAUNCHING }; }
      const again = readJson(lock);
      if (!again) continue;
      if (again.writer?.nonce !== w.nonce) return { refused: RELAUNCHING };
    }
    // This agent's own lock with no run here (relaunchActive excludes one) is a stopped run: resume it.
    const taken = { ...held, writer: me, ...(held.requestId !== msg.requestId ? { also: msg.requestId } : {}) };
    writeJson(lock, taken);
    return { record: taken };
  }
  return { refused: RELAUNCHING };
}
// A Pi that got SIGTERM from a relaunch and did not exit in time (stop_timeout) is shutting down: its queue may be
// lost, so no send reaches it while its process lives. In memory: an agent restart drops the fence.
const stopFences = new Map(); // sessionFile -> { pid }
function stopFence(file) {
  const fence = stopFences.get(file);
  if (!fence) return null;
  if (pidAlive(fence.pid)) return { code: RELAUNCHING.code, message: 'Pi got the stop signal for a relaunch and has not exited; nothing was sent. Send again after Pi is back' };
  stopFences.delete(file);
  return null;
}
// A held send waits at most what its sender waits for the answer, less a margin (the frame's `holdMs`), so a send the
// Host reported as failed never reaches Pi later. A sender that names no wait gets HOLD_DEFAULT_MS, below the Host's
// shortest send timeout (20 s).
const HOLD_DEFAULT_MS = 15_000;

/** Ends the run: the answer for each requestId it served (when `answer`), then the lock and its takeover markers. */
function releaseRelaunch(file, rec, result, answer) {
  if (answer) for (const id of new Set([rec.requestId, rec.also].filter(Boolean))) writeJson(answerFile(id), { state: rec.state, result });
  const lock = lockFile(file), base = path.basename(lock);
  fs.rmSync(lock, { force: true });
  try { for (const f of fs.readdirSync(relaunchDir)) if (f.startsWith(`${base}.taken.`)) fs.rmSync(path.join(relaunchDir, f), { recursive: true, force: true }); } catch {}
}

// While Pi restarts, every send for its Session waits here, in FIFO turns, at most RELOAD_HOLD_MAX at a time, for a
// live control other than the old one (another nonce and pid). Keys never: the pane shows a shell then. The hold
// ends with the run. After a refusal before the stop (`kept`), the old control serves the waiting sends again.
// From the claim until the stop is recorded, the hold is `pending`: it knows no old control yet, so it only waits.
// Waiting sends keep a reference to the hold, so a later step updates the same object.
function holdSends(file, hold) {
  let h = relaunchHolds.get(file);
  if (!h || h.ended) relaunchHolds.set(file, h = { count: 0, tail: Promise.resolve() });
  Object.assign(h, { pending: false, ...hold, ended: null });
}
function endHold(file, outcome) {
  const hold = relaunchHolds.get(file);
  if (!hold || hold.ended) return;
  hold.ended = outcome;
  if (hold.count === 0) relaunchHolds.delete(file);
}
async function holdForRelaunch(file, hold, holdMs) {
  const until = Math.min(hold.until, Date.now() + Math.max(0, Number.isFinite(holdMs) ? holdMs : HOLD_DEFAULT_MS));
  if (hold.count >= RELOAD_HOLD_MAX) return { refused: { code: RELAUNCHING.code, message: `Pi is relaunching and AmPi already holds ${RELOAD_HOLD_MAX} sends for this Session. Send again when it is back` } };
  hold.count++;
  let release;
  const done = new Promise((resolve) => { release = resolve; });
  const turn = hold.tail;
  hold.tail = turn.then(() => done);
  const finish = () => { if (--hold.count === 0 && hold.ended && relaunchHolds.get(file) === hold) relaunchHolds.delete(file); release(); };
  await turn;
  while (!hold.ended && Date.now() < until) {
    if (!hold.pending) for (const n of readDescriptors()) {
      if (n.sessionFile !== file || n.state === 'reloading' || n.nonce === hold.oldNonce || n.pid === hold.oldPid) continue;
      const r = await probe(n);
      if (r) return { ...r, release: finish };
    }
    await sleep(100);
  }
  if (hold.ended) {
    const fenced = stopFence(file);
    if (fenced) { finish(); return { refused: fenced }; }
    const r = await findControl(file);
    if (r && !r.refused) return { ...r, release: () => { r.release?.(); finish(); } };
    if (r?.refused || hold.ended !== 'kept') {
      finish();
      const message = hold.ended === 'started' || hold.ended === 'unknown' ? 'Pi started again without a control socket; send again to type into its pane'
        : 'Pi stopped for a relaunch and did not start again; Resume starts it, then send again';
      return { refused: r?.refused ?? { code: RELAUNCHING.code, message } };
    }
    finish();
    return null;
  }
  finish();
  return { refused: { code: RELAUNCHING.code, message: 'Pi is still relaunching; nothing was sent. Send again after Pi is back' } };
}

/**
 * A foreground process's program name (carrier process(): argv0, else the name). A login shell's `-` is dropped.
 */
const procName = (x) => path.basename(String(x?.argv0 ?? x?.argv?.[0] ?? x?.name ?? '')).replace(/^-/, '');

/** Launch flags a relaunch does not repeat: everything after `pi` but the Session selection. */
function droppedFlags(args) {
  const tokens = String(args || '').split(/\s+/).filter(Boolean);
  const at = tokens.findIndex((t) => path.basename(t) === 'pi');
  const out = [];
  for (let i = at + 1; at >= 0 && i < tokens.length; i++) {
    const t = tokens[i];
    if (t === '--session' || t === '--session-id') { i++; continue; }
    if (t === '--continue' || t === '-c' || t === '--resume' || t === '-r') continue;
    out.push(t.slice(0, 80));
  }
  return out.slice(0, 12);
}

/**
 * What the pane runs now: the bound Pi process, its control, and what a stop would lose. Sends nothing.
 * Pi is the pane's foreground process (the live control's pid, or a process run as `pi`); its shell must outlive it, or
 * the pane would close with Pi. A live control for the file must belong to that process: any other is a second writer.
 */
async function inspectPane(msg, file) {
  const b = await boundPane(msg);
  if (b.error) return { error: b.error[0] === 'binding_changed' ? ['binding_changed', 'the pane no longer shows this Session'] : b.error };
  const info = await carrierCall('process', msg.pane);
  if (info.error) return { error: info.error.code === 'refused' && /unknown|unsupported|not supported|unrecognized/i.test(info.error.message) ? ['carrier_outdated', 'the terminal carrier on this Host cannot report the processes in a pane; update it'] : [info.error.code, info.error.message] };
  const p = info.value ?? {}, fg = p.foreground;
  if (!fg || p.shellOwnsForeground || !Number.isInteger(fg.pid)) return { error: ['not_pi', 'AmPi cannot find the Pi process in this pane'] };
  const ctlPid = readDescriptors().find((d) => d.sessionFile === file && Number.isInteger(d.pid) && pidAlive(d.pid))?.pid;
  const args = await psField(fg.pid, 'args');
  const isPi = fg.pid === ctlPid || procName(fg) === 'pi' || String(args || '').split(/\s+/).some((t) => path.basename(t) === 'pi');
  if (!isPi) return { error: ['not_pi', 'AmPi cannot find the Pi process in this pane'] };
  if (!Number.isInteger(p.shellPid) || p.shellPid === fg.pid) return { error: ['no_shell', 'Pi is the only process in this pane, so it cannot start again there'] };
  const start = await psField(fg.pid, 'lstart');
  if (!start) return { error: ['not_pi', 'the Pi process in this pane exited'] };
  let control = null;
  for (const d of readDescriptors()) {
    if (d.sessionFile !== file || !Number.isInteger(d.pid) || !pidAlive(d.pid)) continue;
    if (d.pid !== fg.pid) return { error: ['pid_mismatch', `another process (pid ${d.pid}) holds this Session's control socket`] };
    if (d.state === 'reloading') return { error: ['control_reloading', 'pi-hc-control in this Pi is reloading; try again in a few seconds'] };
    const r = await probe(d);
    if (r?.value) control = r;
  }
  // Any other live holder, in another control dir or outside any pane: stopping this Pi would leave two writers.
  const held = await heldRefusal(file, fg.pid);
  if (held) return { error: held };
  const v = control?.value;
  const state = b.status?.state;
  const activity = v ? (v.compacting ? 'compacting' : state === 'blocked' ? 'blocked' : v.idle ? 'idle' : 'working') : state === 'working' || state === 'blocked' ? state : 'idle';
  const queued = v ? (v.pending?.steer ?? 0) + (v.pending?.followUp ?? 0) : 0;
  const screen = await carrierCall('screen', msg.pane);
  return {
    pid: fg.pid, start, control, activity, queued,
    editorEmpty: !screen.error && !!screen.value?.alternate && editorEmpty(screen.value.text), dropped: droppedFlags(args),
  };
}

/**
 * Which queued submissions reached the Session file before Pi stopped: a user message with the same text after `size`.
 * Each message settles one submission, so two queued copies of one text need two messages.
 */
function settleQueued(file, rec) {
  const texts = new Map(); // text -> messages left to match
  try {
    const fd = fs.openSync(file, 'r');
    try {
      const len = Math.max(0, fs.fstatSync(fd).size - (rec.size || 0)), buf = Buffer.alloc(len);
      readAt(fd, buf, len, rec.size || 0);
      for (const line of buf.toString('utf8').split('\n')) {
        let e;
        try { e = JSON.parse(line); } catch { continue; }
        const m = e?.type === 'message' && e.message?.role === 'user' ? e.message : null;
        if (!m) continue;
        const parts = typeof m.content === 'string' ? [m.content] : Array.isArray(m.content) ? m.content.filter((c) => c?.type === 'text').map((c) => c.text) : [];
        for (const text of new Set([parts.join(''), ...parts])) texts.set(text, (texts.get(text) ?? 0) + 1);
      }
    } finally { fs.closeSync(fd); }
  } catch {}
  const returned = [], delivered = [];
  // An expanded submission (a skill or template) reaches the file as other text: its outcome stays unknown.
  for (const q of rec.queued || []) {
    if (q.expanded) continue;
    const left = texts.get(q.text) ?? 0;
    if (left > 0) { texts.set(q.text, left - 1); delivered.push(q.submission); } else returned.push(q.submission);
  }
  return { returned, delivered };
}

async function waitFor(pred, ms) {
  for (const until = Date.now() + ms; ;) {
    if (await pred()) return true;
    if (Date.now() >= until) return false;
    await sleep(100);
  }
}
/**
 * Start Pi on `file` in the pane it just left, deciding before `deadline` (plan D3). The pane's shell must own the
 * terminal again, and its last row must be a bare prompt that holds for `shellSettleMs`: a row with other text means
 * someone types there, so AmPi types nothing. Then the carrier types `pi --session <file>` and Enter.
 * Returns { typed: true } | { refused: { reason, plain, raw } } | { unknown: raw } (the line may have been typed).
 */
async function startAgain(rec, file, deadline) {
  const refused = (reason, plain, raw = '') => ({ refused: { reason, plain, raw } });
  let row = null, since = 0, why = refused('shell_not_foreground', "the pane's shell did not get the terminal back");
  for (const until = Math.min(deadline, Date.now() + shellReadyMs); ;) {
    const p = await carrierCall('process', rec.pane);
    if (p.error) return refused('carrier_refused', 'the carrier did not report the pane', `${p.error.code}: ${p.error.message}`);
    const fg = p.value?.foreground;
    if (fg && procName(fg) === 'pi' && !p.value.shellOwnsForeground) return refused('pi_running', 'a Pi runs in the pane again');
    if (p.value?.shellOwnsForeground) {
      const s = await carrierCall('screen', rec.pane, { tailLines: 3 });
      const last = s.error ? null : String(s.value?.text ?? '').trimEnd().split('\n').pop().trimEnd();
      if (last !== row) { row = last; since = Date.now(); }
      if (row !== null && !promptEndRe.test(row)) why = refused('shell_line_not_empty', `the pane's last line does not end like an empty shell prompt ("${row.slice(-40)}"); AmPi typed nothing`);
      else if (row !== null && Date.now() - since >= shellSettleMs) break;
      else why = refused('shell_not_settled', "the pane's shell line kept changing");
    }
    if (Date.now() >= until) return Date.now() >= deadline ? refused('host_slow', 'too little time was left to start Pi') : why;
    await sleep(100);
  }
  const run = await carrierCall('runLine', rec.pane, startCommand(file));
  if (!run.error) return { typed: true };
  const raw = `${run.error.code}: ${run.error.message}`;
  return START_REFUSALS.includes(run.error.code) ? refused('carrier_refused', 'the carrier refused to type the start into the pane', raw) : { unknown: raw };
}
const promptEndRe = new RegExp(cfg.promptEndPattern ?? '[❯$%#>➜λ»]$');

/** The new Pi's control: live on the file, with another nonce than the stopped one. */
async function newControl(file, oldNonce, ms) {
  let found = null;
  await waitFor(async () => {
    for (const d of readDescriptors()) if (d.sessionFile === file && d.state !== 'reloading' && d.nonce !== oldNonce && (found = await probe(d))?.value) return true;
    found = null;
    return false;
  }, ms);
  return found;
}

async function relaunch(msg) {
  if (typeof msg.requestId !== 'string' || !ID_RE.test(msg.requestId)) return fail(msg, 'carrier', 'bad_request', 'requestId must be a UUID');
  if (typeof msg.session !== 'string' || !path.isAbsolute(msg.session) || typeof msg.pane !== 'string' || !msg.pane) return fail(msg, 'carrier', 'bad_request', 'session and pane required');
  if (!carrier) return fail(msg, 'carrier', 'no_route', 'no terminal carrier on this host');
  if (!carrierReady && !await checkCarrier()) return fail(msg, 'carrier', 'carrier_unavailable', 'the terminal carrier on this host does not answer');
  const file = path.resolve(msg.session);
  if (msg.check) {
    if (relaunchActive.has(file) || relaunchLocked(file)) return fail(msg, 'carrier', RELAUNCHING.code, 'Pi is already relaunching in this pane');
    if (stopFence(file)) return fail(msg, 'carrier', 'stop_pending', 'Pi got the stop signal and has not exited yet');
    const i = await inspectPane(msg, file);
    if (i.error) return fail(msg, 'carrier', ...i.error);
    return ackOf(msg, 'carrier', { ok: true, evidence: 'checked', check: { activity: i.activity, queued: i.queued, editorEmpty: i.editorEmpty, dropped: i.dropped, control: !!i.control } });
  }
  let run = relaunchRuns.get(msg.requestId);
  if (!run) {
    run = runRelaunch(msg, file).catch((e) => ({ ok: false, error: { code: 'internal', message: String(e?.message || e).slice(0, 300) } }));
    relaunchRuns.set(msg.requestId, run);
    void run.finally(() => relaunchRuns.delete(msg.requestId));
  }
  ackOf(msg, 'carrier', await run);
}

async function runRelaunch(msg, file) {
  if (relaunchActive.has(file)) return { ok: false, error: RELAUNCHING };
  relaunchActive.add(file);
  try { return await relaunchSteps(msg, file); } finally { relaunchActive.delete(file); endHold(file, 'kept'); }
}

async function relaunchSteps(msg, file) {
  // The Host's timeout for this command is `budgetMs` plus a margin: every wait below fits in what is left.
  const until = Date.now() + Math.max(30_000, Number(msg.budgetMs) || 120_000);
  const left = () => until - Date.now();
  const c = await claimRelaunch(msg, file);
  if (c.answer) return { ...c.answer.result, repeat: true };
  if (c.refused) return { ok: false, error: c.refused };
  let rec = c.record;
  holdSends(file, { pending: true, until });
  const lock = lockFile(file);
  const save = (patch) => { rec = { ...rec, ...patch }; writeJson(lock, rec); };
  const where = () => ({ pane: rec.pane });
  // Nothing was stopped: no answer, so the owner may retry the same request (with force).
  const abandon = (code, message) => { releaseRelaunch(file, rec, null, false); endHold(file, 'kept'); return { ok: false, error: { code, message }, ...where() }; };
  const finish = (state, result) => { rec.state = state; releaseRelaunch(file, rec, result, true); endHold(file, state); rediscover(); return result; };
  if (rec.state === 'checking') {
    // A Pi that an earlier relaunch signalled is still exiting: never signal it again.
    if (stopFence(file)) return abandon('stop_pending', 'Pi got the stop signal and has not exited yet');
    const i = await inspectPane(msg, file);
    if (i.error) return abandon(...i.error);
    if (!msg.force && (i.activity !== 'idle' || i.queued)) return abandon('busy', i.queued && i.activity === 'idle' ? `Pi holds ${i.queued} queued message${i.queued === 1 ? '' : 's'}` : `Pi is ${i.activity === 'compacting' ? 'compacting' : i.activity === 'blocked' ? 'waiting for an answer' : 'running a turn'}`);
    if (!msg.force && !i.editorEmpty) return abandon('editor_not_empty', "The Pi pane's input box has text, or AmPi cannot read it");
    if (left() < relaunchStopMs + agentStartMs + 10_000) return abandon('host_slow', 'too little time was left to relaunch Pi safely');
    const oldNonce = i.control?.descriptor.nonce ?? null;
    holdSends(file, { oldNonce, oldPid: i.pid, until });
    // The queue and the file size right before the stop: what reached the file afterwards was delivered.
    // The size first: a message written between the two reads lands after `size`, so it counts as delivered.
    let size = 0;
    try { size = fs.statSync(file).size; } catch {}
    const now = i.control ? await probe(i.control.descriptor) : null;
    const queued = (now?.value?.submissions ?? []).filter((s) => s?.state === 'queued' && typeof s.submission === 'string')
      .map((s) => ({ submission: s.submission, text: String(s.text ?? ''), ...(s.expanded || s.truncated ? { expanded: true } : {}) }));
    save({ state: 'stopping', pid: i.pid, start: i.start, oldNonce, size, queued, dropped: i.dropped });
    try { process.kill(i.pid, 'SIGTERM'); } catch (e) { if (e.code !== 'ESRCH') return abandon('stop_failed', `AmPi could not signal Pi: ${e.code || e.message}`); }
  } else holdSends(file, { oldNonce: rec.oldNonce ?? null, oldPid: rec.pid, until });
  if (rec.state === 'stopping') {
    // Never signal again: wait for the recorded process (same pid and start time) to exit and its control to close.
    const gone = await waitFor(async () => !await sameProcess(rec.pid, rec.start) && !liveDescriptorFor(file), Math.max(0, Math.min(relaunchStopMs, left())));
    if (!gone) {
      // The signal was sent, so this is an outcome: answer it (a retry never signals again), fence the exiting Pi,
      // and refuse the held sends. Its queue may be lost.
      stopFences.set(file, { pid: rec.pid });
      return finish('stop_timeout', { ok: false, error: { code: 'stop_timeout', message: `Pi got the stop signal but did not exit in ${Math.round(relaunchStopMs / 1000)} s; AmPi started nothing` }, ...where(), stopped: { pid: rec.pid, signal: 'SIGTERM' } });
    }
    save({ state: 'stopped', ...settleQueued(file, rec) });
  }
  const stopped = { pid: rec.pid, signal: 'SIGTERM' };
  const outcome = () => ({ stopped, returned: rec.returned ?? [], delivered: rec.delivered ?? [], ...(rec.dropped?.length ? { dropped: rec.dropped } : {}) });
  if (rec.state === 'stopped') {
    // Two-writer guard, right before the start: no live control names the file, and no Pi runs in the pane.
    const held = await heldRefusal(file);
    if (held) return finish('refused', { ok: false, error: { code: held[0], message: `Pi stopped and did not start again. ${held[1]}` }, ...where(), ...outcome() });
    const info = await carrierCall('process', rec.pane);
    const fg = info.value?.foreground;
    if (fg && !info.value.shellOwnsForeground && procName(fg) === 'pi')
      return finish('refused', { ok: false, error: { code: 'already_running', message: 'a Pi runs in the pane again; AmPi started nothing' }, ...where(), ...outcome() });
    if (left() < agentStartMs + 5000) {
      // The lock stays at `stopped`: a retry of this request starts Pi.
      endHold(file, 'stopped');
      return { ok: false, error: { code: 'start_deferred', message: 'Pi stopped, but too little time was left to start it; a retry of this request starts it' }, ...where(), ...outcome() };
    }
    save({ state: 'starting' });
    const restart = await startAgain(rec, file, until - agentStartMs - 5000);
    if (restart.refused) {
      const { reason, plain, raw } = restart.refused;
      return finish('refused', { ok: false, error: { code: 'start_refused', message: `Pi stopped and did not start again: ${plain}`, detail: `${reason}: ${raw}`.slice(0, 300), command: startCommand(file) }, ...where(), ...outcome() });
    }
    // The proof of a start: Pi reports itself in the pane (OSC 7501 app=pi), then its new control answers and names
    // this pane among its carrier targets.
    const ms = Math.max(0, Math.min(agentStartMs, left() - 1000));
    const ready = await waitStatus(rec.pane, piReady, ms);
    const ctl = ready ? await newControl(file, rec.oldNonce ?? null, Math.max(0, Math.min(relaunchControlMs, left() - 1000))) : null;
    const bound = !!ctl && (controlTargets(ctl).length === 0 || controlTargets(ctl).some((t) => sameTarget(t, rec.pane)));
    const evidence = ready && bound ? 'started' : 'unknown';
    const warning = restart.unknown ? `the carrier may have typed the start: ${restart.unknown}`
      : !ready ? 'AmPi typed the start into the pane, but Pi did not report itself there'
        : !ctl ? 'Pi started in the pane, but its control socket did not answer'
          : !bound ? "Pi's control names another pane" : '';
    return finish(evidence, { ok: true, evidence, startedBy: 'carrier', ...where(), ...outcome(), ...(ctl ? { nonce: ctl.descriptor.nonce } : {}), ...(warning ? { warning: warning.slice(0, 300) } : {}) });
  }
  // `starting`: an earlier run typed the start; its outcome is unknown. Never start a second Pi.
  const ctl = await newControl(file, rec.oldNonce ?? null, Math.max(0, Math.min(2000, left())));
  if (ctl) return finish('started', { ok: true, evidence: 'started', ...where(), ...outcome(), nonce: ctl.descriptor.nonce });
  return finish('unknown', { ok: false, error: { code: 'outcome_unknown', message: 'an earlier attempt may have started Pi in the pane; check the pane, and Resume if it shows a shell' }, ...where(), ...outcome() });
}

// The self-contained bundle owns service discovery; this agent only relays frames.
function loadArc(bundle, known) {
  if (quitting) return;
  if (arcRelay) return arcRelay;
  return arcRelay = import('data:text/javascript;base64,' + Buffer.from(bundle).toString('base64')).then(m => quitting ? null : m.relay(bundle, { host: cfg.host || os.hostname(), agentDir, known: known || {}, emit: out })).catch(e => { out({ t: 'arc.error', detail: String(e?.message || e) }); return null; });
}
if (cfg.arcBundle) loadArc(cfg.arcBundle, cfg.arcKnown);
async function command(msg) {
  if (msg.t === 'arc.bundle') { if (typeof msg.bundle === 'string') await loadArc(msg.bundle, msg.known); return; }
  if (msg.t === 'arc.request') { const relay = await arcRelay; if (relay) return relay.command(msg); out({ t: 'arc.ack', requestId: msg.requestId, result: { outcome: 'unknown' } }); return; }
  if (msg.t === 'forget') {
    const p = msg.path;
    // An alias shares its file with a tracked copy: dropping it untracks nothing, and records no watermark.
    if (aliases.has(p)) return ackOf(msg, null, { ok: true, evidence: 'alias' });
    if (typeof p !== 'string' || !tracked.has(p) && !forgotten.has(p)) return fail(msg, null, 'source_unknown', 'Source is not tracked; keep the local copy');
    if (lastAgents.some(a => a.session === p && (a.pane || a.control?.live))) return fail(msg, null, 'source_live', 'Session is live');
    let st;
    try { st = fs.statSync(p); } catch { return fail(msg, null, 'source_missing', 'Original is unavailable; keep the local evidence'); }
    if (msg.bytes !== st.size || msg.watermark && (msg.watermark.size !== st.size || msg.watermark.mtimeMs !== st.mtimeMs)) return fail(msg, null, 'source_changed', 'Source changed; refresh before eviction');
    forgotten.set(p, { size: st.size, mtimeMs: st.mtimeMs });
    tracked.delete(p); delete offsets[p]; sessionIds.delete(p);
    return ackOf(msg, null, { ok: true, evidence: 'untracked', watermark: { size: st.size, mtimeMs: st.mtimeMs } });
  }
  if (msg.t === 'watch') { watched = new Set(msg.panes || []); return; }
  if (msg.t === 'submit') return submit(msg);
  if (msg.t === 'abort') return abort(msg);
  if (msg.t === 'commands') return viaCommandControl(msg, { op: 'commands' });
  if (msg.t === 'command') return slashCommand(msg);
  if (msg.t === 'screen') return screen(msg);
  if (msg.t === 'spawn') return spawnAgent(msg);
  if (msg.t === 'close') return closePane(msg);
  if (msg.t === 'relaunch') return relaunch(msg);
  if (msg.id !== undefined) fail(msg, null, 'unknown_command', `unknown command ${String(msg.t).slice(0, 40)}`);
}
let inBuf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => {
  inBuf += d;
  let i;
  while ((i = inBuf.indexOf('\n')) >= 0) {
    const line = inBuf.slice(0, i); inBuf = inBuf.slice(i + 1);
    let msg;
    try { msg = JSON.parse(line); } catch { continue; }
    command(msg).catch((e) => { if (msg.id !== undefined) fail(msg, null, 'internal', String(e?.message || e)); });
  }
});
process.stdin.on('end', () => quit(0, 'stdin end; the hub closed'));

let tailing = false;
async function liveTail() {
  if (!carrier || !carrierReady || tailing) return;
  tailing = true;
  try {
    await Promise.all(lastAgents.map(async (a) => {
      if (!a.pane || !watched.has(a.pane)) return;
      const active = a.status === 'working' || a.status === 'blocked' || Date.now() < (forceUntil.get(a.pane) || 0);
      if (!active) {
        if (liveLast.get(a.pane)) { liveLast.set(a.pane, ''); out({ t: 'live', pane: a.pane, session: a.session, text: '', at: Date.now() }); }
        return;
      }
      const r = await carrierCall('screen', a.pane);
      if (r.error) return;
      const text = String(r.value?.text ?? '');
      if (liveLast.get(a.pane) === text) return;
      liveLast.set(a.pane, text);
      out({ t: 'live', pane: a.pane, session: a.session, text, at: Date.now() });
    }));
  } finally { tailing = false; }
}
// ---- optional Team view: Pi Team Bright's public observation contract, only if installed here ----
// Pi lists installed packages in settings.json; accept only the package named @hypercarrier/pi-team-bright.
function ptbObservationFile() {
  if (cfg.ptbObservation) return cfg.ptbObservation;
  let pkgs = [];
  try { pkgs = JSON.parse(fs.readFileSync(path.join(agentDir, 'settings.json'), 'utf8')).packages || []; } catch {}
  for (const p of pkgs) {
    const src = typeof p === 'string' ? p : p?.source;
    if (typeof src !== 'string') continue;
    const root = src.startsWith('npm:') ? path.join(agentDir, 'npm/node_modules', src.slice(4).replace(/(.)@[^/]*$/, '$1'))
      : /^\w+:/.test(src) ? null : path.resolve(agentDir, src.replace(/^~(?=\/)/, os.homedir()));
    if (!root) continue;
    try { if (JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).name !== '@hypercarrier/pi-team-bright') continue; } catch { continue; }
    const f = path.join(root, 'dist/public/observation.js');
    if (fs.existsSync(f)) return f;
  }
  return null;
}
let ptb; // undefined: not loaded yet; null: not installed on this host
let teamOf = new Map(); // pane -> { pane, session, team, member, role }
let recorded = [], teamTasks = {}; // recorded Memberships and public Task observations, independent of live panes
let teamsBusy = false, teamsSent = '', goodAt = 0; // goodAt: time of the last applied snapshot
// Same join rule as tools/pi-teams-hierarchy: exact carrier target + exact Session path, current, exactly one match.
// A Membership's terminal target counts when its backend is this Host's carrier kind (identity().carrier).
const ownTarget = (t) => !!t && typeof t.targetId === 'string' && !!carrierId?.carrier && t.backend === carrierId.carrier;
async function readTeams() {
  if (teamsBusy || cfg.teams === false) return;
  teamsBusy = true;
  try {
    if (ptb === undefined) {
      const f = ptbObservationFile();
      ptb = f ? await import(require('url').pathToFileURL(f).href).catch(() => null) : null;
    }
    if (!ptb?.readObservationSnapshot) return report('absent');
    const snap = await ptb.readObservationSnapshot({ deadlineMs: 1000 });
    if (snap?.schema !== 'pi-teams-observation/1') return report('error', [`schema ${String(snap?.schema).slice(0, 40)}`]);
    const codes = [...new Set(snap.issues.map((i) => i.code))];
    if (snap.availability === 'unavailable') return report('unavailable', codes); // absence is not evidence: keep the last view
    const nextRecorded = [], nextTasks = {};
    for (const team of snap.teams) {
      let tasks = [], taskAvailability = 'unavailable', issues = (team.issues ?? []).map(i => i.code);
      if (!ptb.readTaskSnapshot) issues.push('task_reader_missing');
      else {
        try {
          const read = await ptb.readTaskSnapshot({ teamName: team.teamName, deadlineMs: 1000 });
          if (read?.schema !== 'pi-team-tasks/1' || read.teamName !== team.teamName) issues.push('task_schema_unsupported');
          else if (read.availability !== 'available') issues.push(...(read.issues?.length ? read.issues : ['task_authority_unavailable']));
          else { tasks = read.tasks; taskAvailability = 'available'; }
        } catch { issues.push('task_read_failed'); }
      }
      const members = team.memberships.map(m => ({ team: team.teamName, member: m.memberName, role: m.coordinationRole,
        ...(m.session?.kind === 'pi-jsonl-path' ? { session: sessionPath(m.session.locator) } : {}),
        ...(ownTarget(m.terminalTarget) ? { pane: m.terminalTarget.targetId } : {}) }));
      for (const m of members) if (m.session) track(m.session);
      nextRecorded.push(...members);
      nextTasks[team.teamName] = { availability: taskAvailability, tasks, issues: [...new Set(issues)] };
    }
    if (snap.availability === 'partial') for (const name of Object.keys(teamTasks)) {
      if (!nextTasks[name]) {
        nextRecorded.push(...recorded.filter(m => m.team === name));
        nextTasks[name] = { availability: 'unavailable', tasks: [], issues: ['task_membership_read_partial'] };
      }
    }
    recorded = nextRecorded; teamTasks = nextTasks;
    const members = snap.teams.flatMap((t) => t.memberships).filter((m) =>
      ownTarget(m.terminalTarget) && m.session?.kind === 'pi-jsonl-path');
    const next = new Map();
    for (const a of lastAgents) {
      if (!a.pane || !a.session || !a.pi) continue; // a Pi target bound to an exact Session path
      const exact = members.filter((m) => sameTarget(m.terminalTarget.targetId, a.pane) && sessionPath(m.session.locator) === a.session);
      const cur = exact.filter((m) => m.lifecycle?.state === 'current');
      const prev = teamOf.get(a.pane);
      if (cur.length === 1) next.set(a.pane, { pane: a.pane, session: a.session, membership: cur[0].membershipId, team: cur[0].teamName, member: cur[0].memberName, role: cur[0].coordinationRole });
      // A partial snapshot cannot clear a label by absence; an ended exact Membership or a new Session can.
      else if (snap.availability === 'partial' && prev?.session === a.session && cur.length === 0 && !exact.length) next.set(a.pane, prev);
      else if (cur.length > 1 && prev?.session === a.session) next.set(a.pane, prev); // ambiguous: unchanged
    }
    teamOf = next; goodAt = Date.now();
    report(snap.availability, codes);
  } catch (e) { report('error', [String(e?.message || e).slice(0, 120)]); } finally { teamsBusy = false; }
}
// status: absent (not installed) | available | partial | unavailable | error. Members keep the last good join.
function report(status, codes = []) {
  const msg = { t: 'teams', status, codes, members: [...teamOf.values()], recorded, tasks: teamTasks };
  const key = JSON.stringify(msg); // goodAt moves on every good read; it rides along but never triggers a send
  if (key !== teamsSent) { teamsSent = key; out({ ...msg, goodAt, at: Date.now() }); }
}

// ---- model limits: context windows and the Auto Compact working budget, as Pi and hc-hud resolve them ----
// Windows layer as Pi's model registry does: refreshed provider catalogs (models-store.json), then models.json
// `models` entries, then models.json `modelOverrides`. Built-in catalogs never refreshed here and extension
// providers are not visible. Sent only when the files change.
// The Auto Compact budget is hc-auto-compact's own resolution (resolve.mjs), which the hub sends as a data: module
// (cfg.autoCompactResolve; apps/ampi/src/pi/agent-modules.ts). Each file's stamp is `mtime:size`, or `-` when it is
// absent.
let limitsKey = '', limitsSent = '', resolveAutoCompact = null;
function readLimits() {
  const files = ['models-store.json', 'models.json', 'settings.json'].map((f) => path.join(agentDir, f));
  const key = files.map((f) => { try { const s = fs.statSync(f); return `${s.mtimeMs}:${s.size}`; } catch { return '-'; } }).join('|');
  if (key === limitsKey) return;
  limitsKey = key;
  const json = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return {}; } };
  const [store, models, settings] = files.map(json);
  const windows = {};
  const put = (provider, id, n) => { if (typeof id === 'string' && Number.isSafeInteger(n) && n > 0) windows[`${provider}/${id}`] = n; };
  for (const [provider, p] of Object.entries(store || {})) for (const m of p?.models || []) put(provider, m?.id, m?.contextWindow);
  for (const [provider, p] of Object.entries(models?.providers || {})) {
    for (const m of p?.models || []) put(provider, m?.id, m?.contextWindow);
    for (const [id, o] of Object.entries(p?.modelOverrides || {})) put(provider, id, o?.contextWindow);
  }
  // The global settings only: project settings apply to trusted projects, which this agent does not resolve.
  // Without a budget the meter measures against the window.
  const ac = resolveAutoCompact?.(settings).settings;
  const perModel = Object.fromEntries(Object.entries(ac?.modelOverrides || {}).map(([k, v]) => [k, v.budget_tokens]));
  const budget = ac?.budget_tokens !== undefined || Object.keys(perModel).length ? { tokens: ac.budget_tokens, models: perModel } : null;
  const msg = { t: 'limits', windows, budget };
  const sent = JSON.stringify(msg);
  if (sent !== limitsSent) { limitsSent = sent; out({ ...msg, at: Date.now() }); }
}

if (tracing) traceEvents.push({ ph: 'i', s: 'p', name: 'hello', cat: 'startup', ts: traceNow(), pid: process.pid, tid: 0 });
out({ t: 'hello', host: cfg.host || os.hostname(), pid: process.pid, carrier: !!carrier, control: (() => { try { return fs.readdirSync(controlDir).some((f) => f.endsWith('.json')); } catch { return false; } })(), at: Date.now() });
// The hub's copies seed the spellings, so a copied path stays its file's path across agent restarts: the real
// spelling first, else the first in index order. Every other copied spelling of that file is an alias; the hub drops
// its copy (a hub before this rule copied one file under two paths).
{
  const known = Object.keys(offsets).map((p) => [p, realOf(path.resolve(p))]).filter(([, real]) => real !== null);
  for (const [p, real] of known) if (p === real) spellings.set(real, p);
  for (const [p, real] of known) if (!spellings.has(real)) spellings.set(real, p);
  for (const [p, real] of known) if (spellings.get(real) !== p) { aliases.set(p, spellings.get(real)); out({ t: 'alias', path: p, canonical: spellings.get(real) }); }
}
for (const p of Object.keys(offsets)) track(p);
discover();
setInterval(discover, discoverMs);
// Limits start once the resolver loads. A resolver that fails to load leaves the meter on the window, and says why.
import(cfg.autoCompactResolve).then((m) => { resolveAutoCompact = m.resolveAutoCompactSettings; }, (error) => {
  process.stderr.write(`hc-auto-compact resolver: ${error?.message || error}\n`);
}).then(() => { readLimits(); setInterval(readLimits, discoverMs); });
setInterval(pump, pollMs);
setInterval(liveTail, 1000);
setTimeout(readTeams, 1500); // after the first agent list
setInterval(readTeams, cfg.teamsMs ?? 5000);
setInterval(() => out({ t: 'beat', at: Date.now() }), 5000);
