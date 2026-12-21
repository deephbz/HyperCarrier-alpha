// A fake terminal carrier for the Pi backend tests: implements the carrier seam (src/pi/carrier.cjs) over a JSON
// state file that the test edits (FAKE_CARRIER_STATE), and records every write call (FAKE_CARRIER_LOG). The Host
// agent loads it through `cfg.carrierModule`.
//
// State (all names synthetic):
//   workspaces [{workspace_id, label}]            carrier groups
//   tabs       [{tab_id, workspace_id?, label}]   carrier windows (workspace from the `w:` prefix when absent)
//   agents     [{pane_id, workspace_id, tab_id, label?, cwd, agent?, agent_status?, agent_session?, pi?, line?, screen?,
//               typed?, startSession?, ran?, noShell?}]  carrier targets. A target with agent "pi" reports program
//              status {app: pi, state: agent_status} while its `pi` process lives (or has none); agent_session
//              {kind: path, value} is its resume record. `pi: {pid}` is the foreground process; without a live one
//              the shell owns the terminal. `line` is the shell's input line; `screen` what Pi shows.
//   shellPid, piBin, piOpts, sessionsDir, seq, carrier (identity kind, default "rex")
//   unreachable    every call fails `unreachable`
//   layoutError, createError, createDelayMs, closeDelayMs, runLineError, keysError, typeError, labelError  failure knobs
//   shellStartingCalls  process() reports a program in the foreground this many times (a shell still starting)
//   foregroundProgram {pid, name}  a program other than the shell holds the terminal
//   typedUndetected a Pi started by runLine reports no program status
//   spellings  {path: spelling}  a resume record names its Session file by the spelling its Pi wrote, which may not be AmPi's
// FAKE_CARRIER_LISTS, when set, gets one byte per layout() call: a test counts the agent's discovery passes by it.
'use strict';
const fs = require('fs');
const path = require('path');
const cp = require('child_process');
const { CarrierError } = require('../src/pi/carrier.cjs');
const { replaceFile, appendRecord } = require('./fixture-files.cjs');

const KEY_NAMES = ['alt+enter', 'esc', 'enter', 'backspace', 'ctrl+u', 'ctrl+c', 'tab'];
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
const EMPTY_EDITOR = ['─'.repeat(40), '', '─'.repeat(40), '~/work', ''].join('\n');

function createCarrier() {
  const stateFile = process.env.FAKE_CARRIER_STATE, logFile = process.env.FAKE_CARRIER_LOG;
  const load = () => JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  const save = (s) => replaceFile(stateFile, JSON.stringify(s));
  const log = (...call) => appendRecord(logFile, call);
  const open = () => {
    const s = load();
    if (s.unreachable) throw new CarrierError('unreachable', 'fake carrier unreachable');
    return s;
  };
  const paneOf = (s, id) => s.agents.find((x) => x.pane_id === id);
  const need = (s, id) => {
    const p = paneOf(s, id);
    if (!p) throw new CarrierError('not_found', `no target ${id}`);
    return p;
  };
  const piLive = (p) => !!(p.pi && alive(p.pi.pid));
  // A Pi with no process of its own (a test-made pane) counts as running while it says it is a Pi.
  const isPi = (p) => p.agent === 'pi' && (!p.pi || piLive(p));
  // A test-made Pi stands in a synthetic process: a pid above any real one, fixed per target, named like Pi's node.
  const madePid = (id) => 4_000_000 + [...String(id)].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 1_000_000, 7);
  const piProc = (p) => piLive(p) ? p.pi : (p.agent === 'pi' && !p.pi ? { pid: madePid(p.pane_id) } : null);
  const windowGroup = (s, t) => t.workspace_id ?? s.agents.find((p) => p.tab_id === t.tab_id)?.workspace_id ?? String(t.tab_id).split(':')[0];
  const statusOf = (p) => {
    if (!isPi(p)) return null;
    const st = p.agent_status;
    return { app: 'pi', state: ['idle', 'working', 'done', 'blocked', 'error'].includes(st) ? st : 'idle', ...(p.status_kind ? { kind: p.status_kind } : {}) };
  };
  const fail = (s, knob, method) => { if (s[knob]) throw new CarrierError(s[knob], `fake ${method} error`); };

  function runShellLine(s, p, line) {
    (p.ran || (p.ran = [])).push(line);
    p.line = { left: '', right: '' };
    const m = /^(?:PI_CODING_AGENT_DIR=\S+ )?pi (--session|--session-id) (\S+)$/.exec(line.trim());
    if (!m) return;
    const file = m[1] === '--session' ? m[2] : null;
    if (s.piBin) {
      const child = cp.spawn(process.execPath, [s.piBin, m[1], m[2]], { detached: true, stdio: 'ignore', env: { ...process.env, FAKE_PI: JSON.stringify(s.piOpts || {}) } });
      child.unref();
      p.pi = { pid: child.pid };
    }
    delete p.typed;
    delete p.line; // Pi owns the terminal now: its editor takes the keys
    if (s.typedUndetected) { delete p.agent; delete p.agent_status; delete p.agent_session; return; }
    Object.assign(p, { agent: 'pi', agent_status: 'idle', agent_session: file ? { kind: 'path', agent: 'pi', value: file } : { kind: 'none' } });
    if (!file) p.startSession = m[2];
  }
  // Like Pi, a new Session gets its file with the first message.
  function piSubmit(s, p, text) {
    if (!p.startSession || !s.sessionsDir) return;
    const id = p.startSession, file = path.join(s.sessionsDir, `${id}.jsonl`), now = new Date().toISOString();
    fs.writeFileSync(file, JSON.stringify({ type: 'session', version: 3, id, timestamp: now, cwd: p.cwd }) + '\n'
      + JSON.stringify({ type: 'message', id: 'm1', parentId: null, timestamp: now, message: { role: 'user', content: [{ type: 'text', text }], timestamp: Date.now() } }) + '\n');
    delete p.startSession;
    p.agent_session = { kind: 'path', agent: 'pi', value: file };
  }

  const carrier = {
    kind: 'fake',
    async identity() {
      const s = open();
      // FAKE_CARRIER_CHILD_FACTS: a child the carrier starts records what reached it (as a carrier CLI call would).
      const facts = process.env.FAKE_CARRIER_CHILD_FACTS;
      if (facts) cp.spawnSync(process.execPath, ['-e', `require("fs").appendFileSync(${JSON.stringify(facts)}, JSON.stringify({hasConfig:Object.hasOwn(process.env,"HCM_CFG"),maxArgBytes:Math.max(...process.argv.map(a=>Buffer.byteLength(a))),maxEnvBytes:Math.max(...Object.entries(process.env).map(([k,v])=>Buffer.byteLength(k+"="+v)))})+"\\n")`], { stdio: 'ignore' });
      return { carrier: s.carrier ?? 'rex', server: 'fake', version: '0.0.0-fake', apiRevision: 1 }; },
    async layout() {
      if (process.env.FAKE_CARRIER_LISTS) fs.appendFileSync(process.env.FAKE_CARRIER_LISTS, '.');
      const s = open();
      fail(s, 'layoutError', 'layout');
      return s.workspaces.map((w) => ({
        id: w.workspace_id, label: w.label ?? '',
        windows: s.tabs.filter((t) => windowGroup(s, t) === w.workspace_id).map((t) => ({
          id: t.tab_id, label: t.label ?? '',
          targets: s.agents.filter((p) => p.tab_id === t.tab_id).map((p, i) => ({ id: p.pane_id, label: p.label ?? p.name ?? '', rect: { x: i * 40, y: 0, width: 40, height: 20 } })),
        })),
      }));
    },
    async target(id) {
      const s = open(), p = paneOf(s, id);
      return p ? { id, group: p.workspace_id, window: p.tab_id, label: p.label ?? p.name ?? '', exists: true } : { id, group: null, window: null, label: null, exists: false };
    },
    async process(id) {
      const s = open(), p = need(s, id);
      // A new target's shell runs its startup files first: for `shellStartingCalls` reads a program holds the terminal.
      if (s.shellStartingCalls > 0) { s.shellStartingCalls--; save(s); return { shellPid: s.shellPid ?? null, foreground: { pid: 1, name: 'zsh-init', argv0: 'zsh-init', cwd: null }, shellOwnsForeground: false }; }
      const pi = piProc(p), shell = p.noShell && pi ? pi.pid : s.shellPid ?? null;
      if (pi) return { shellPid: shell, foreground: { pid: pi.pid, name: 'node', argv0: 'pi', cwd: p.cwd ?? null }, shellOwnsForeground: false };
      if (s.foregroundProgram) return { shellPid: shell, foreground: { pid: s.foregroundProgram.pid, name: s.foregroundProgram.name, argv0: s.foregroundProgram.name, cwd: p.cwd ?? null }, shellOwnsForeground: false };
      return { shellPid: shell, foreground: shell ? { pid: shell, name: 'zsh', argv0: '-zsh', cwd: p.cwd ?? null } : null, shellOwnsForeground: !!shell || !p.pi };
    },
    async programStatus(id) { return statusOf(need(open(), id)); },
    async resume(id) {
      const s = open(), p = need(s, id);
      // owner: the Pi process the record belongs to (as Rex reports it). `resumeOwner` sets another one: a stale record.
      const pi = piProc(p), owner = p.resumeOwner !== undefined ? p.resumeOwner : pi ? { pid: pi.pid, name: 'node' } : null;
      return isPi(p) && p.agent_session?.kind === 'path' ? { command: ["pi", "--session", s.spellings?.[p.agent_session.value] ?? p.agent_session.value], app: "pi", owner } : null;
    },
    async screen(id, opts = {}) {
      const s = open(), p = need(s, id);
      let text, alternate;
      if (isPi(p)) { text = p.screen ?? EMPTY_EDITOR; alternate = true; }
      else {
        const line = p.line || { left: '', right: '' };
        text = `~/work\n❯ ${line.left}${line.right}`;
        alternate = false;
      }
      const rows = text.replace(/\s+$/, '').split('\n');
      const tail = opts.tailLines ? rows.slice(-opts.tailLines) : rows;
      return { text: tail.join('\n'), alternate, lines: tail.length };
    },
    async type(id, text) {
      const s = open(), p = need(s, id);
      log('type', id, text);
      fail(s, 'typeError', 'type');
      if (isPi(p) && !p.line) p.typed = (p.typed ?? '') + text;
      else (p.line || (p.line = { left: '', right: '' })).left += text;
      save(s);
    },
    async keys(id, names) {
      const s = open(), p = need(s, id);
      log('keys', id, ...names);
      fail(s, 'keysError', 'keys');
      const bad = names.find((k) => !KEY_NAMES.includes(k));
      if (bad) throw new CarrierError('refused', `unsupported key ${bad}`);
      for (const k of names) {
        if (isPi(p) && !p.line) {
          if (k === 'enter') { piSubmit(s, p, p.typed ?? ''); (p.submitted || (p.submitted = [])).push(p.typed ?? ''); p.typed = ''; }
          continue;
        }
        const line = p.line || (p.line = { left: '', right: '' });
        if (k === 'ctrl+u') { line.left = ''; line.right = ''; }
        else if (k === 'backspace') line.left = line.left.slice(0, -1);
        else if (k === 'enter') runShellLine(s, p, line.left + line.right);
      }
      save(s);
    },
    async runLine(id, commandLine) {
      const s = open(), p = need(s, id);
      log('runLine', id, commandLine);
      fail(s, 'runLineError', 'runLine');
      if (piLive(p) || s.foregroundProgram) throw new CarrierError('busy', 'a program owns the foreground');
      const line = p.line || { left: '', right: '' };
      runShellLine(s, p, line.left + commandLine + line.right);
      save(s);
    },
    async create(opts) {
      let s = open();
      log('create', opts);
      if (s.createDelayMs) { await sleep(s.createDelayMs); s = open(); }
      fail(s, 'createError', 'create');
      const n = s.seq = (s.seq || 0) + 1;
      let pane;
      if (opts.beside) {
        const b = need(s, opts.beside);
        pane = { pane_id: `${b.workspace_id}:n${n}`, workspace_id: b.workspace_id, tab_id: b.tab_id };
      } else {
        const ws = `wn${n}`;
        s.workspaces.push({ workspace_id: ws, label: opts.label });
        s.tabs.push({ tab_id: `${ws}:t1`, workspace_id: ws, label: '1' });
        pane = { pane_id: `${ws}:p1`, workspace_id: ws, tab_id: `${ws}:t1` };
      }
      s.agents.push({ ...pane, cwd: opts.cwd, agent_status: 'unknown', agent_session: { kind: 'none' } });
      save(s);
      return pane.pane_id;
    },
    async label(id, text) {
      const s = open(), p = need(s, id);
      log('label', id, text);
      fail(s, 'labelError', 'label');
      p.label = text;
      save(s);
    },
    async close(id) {
      const s = open();
      log('close', id);
      s.agents = s.agents.filter((p) => p.pane_id !== id);
      save(s);
      // The target is gone before the carrier replies: a discovery pass can report it first.
      if (s.closeDelayMs) await sleep(s.closeDelayMs);
    },
    // Events by polling the state file: target set and program status changes, after one `resync`.
    events(onEvent, onState) {
      let last = null, on = true;
      const snap = () => {
        try {
          const s = load();
          return new Map(s.agents.map((p) => [p.pane_id, { key: JSON.stringify([statusOf(p), p.agent_session, piLive(p)]), status: statusOf(p) }]));
        } catch { return null; }
      };
      const tick = () => {
        if (!on) return;
        const now = snap();
        if (now && last) {
          for (const [id, v] of now) {
            if (!last.has(id)) onEvent({ type: 'target_created', target: id, group: '' });
            else if (last.get(id).key !== v.key) { onEvent({ type: 'process', target: id }); onEvent({ type: 'program_status', target: id, status: v.status }); }
          }
          for (const id of last.keys()) if (!now.has(id)) onEvent({ type: 'target_closed', target: id, group: '' });
        }
        if (now) last = now;
      };
      last = snap();
      setImmediate(() => { if (on) { onState?.('connected'); onEvent({ type: 'resync' }); } });
      const timer = setInterval(tick, 50);
      timer.unref();
      return () => { on = false; clearInterval(timer); onState?.('closed'); };
    },
  };
  return carrier;
}

module.exports = { createCarrier };
