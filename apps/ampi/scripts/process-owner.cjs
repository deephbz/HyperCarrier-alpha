// Disposable drivers use process generations to observe owner death, including SIGKILL.
// This module never signals a PID. Production residents do not use this lifetime.
//
// One ps call observes a process. Its answer proves a generation alive or proves it gone; a call that cannot answer
// (past its bound on a loaded machine, or a failed spawn) proves neither. Signal only a proven-live generation
// (ownerAlive); end a lifetime only on a proven death (ownerGone).
const { execFileSync } = require('node:child_process');
/** The generation of `pid` now: its identity, null when ps proves it absent or ended, undefined when ps cannot answer. */
function observe(pid) {
 if (!Number.isSafeInteger(pid) || pid <= 1) return null;
 let row;
 try {
  row = execFileSync('ps', ['-p', String(pid), '-o', 'stat=,lstart='], { encoding: 'utf8', timeout: 1000, env: { ...process.env, LC_ALL: 'C' }, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
 } catch (error) {
  // ps exits 1 with no row when no process has the pid. A timeout or spawn failure has no exit status.
  return error.status === 1 && !String(error.stdout ?? '').trim() ? null : undefined;
 }
 const [, state, started] = /^(\S+)\s+(.*)$/.exec(row) ?? [];
 if (!started) return undefined;
 if (/^[ZXx]/.test(state) || (process.platform === 'darwin' && state.includes('E'))) return null;
 // ps start times have one-second resolution. This guards ordinary reuse, not same-second reuse.
 return JSON.stringify({ pid, started });
}
/**
 * The generation to watch or signal, or null when ps proves none. A capture needs an answer: a call that cannot answer
 * is asked again, up to five times, so one slow ps call never turns a live owner into "no owner".
 */
function processIdentity(pid) {
 for (let attempt = 0; attempt < 5; attempt++) {
  const identity = observe(pid);
  if (identity !== undefined) return identity;
 }
 return null;
}
function pidOf(identity) {
 try { return JSON.parse(identity).pid; } catch { return undefined; }
}
/** Proven alive: the same generation answered. Gate every signal on this. */
function ownerAlive(identity) {
 if (!identity) return false;
 const pid = pidOf(identity);
 return pid !== undefined && observe(pid) === identity;
}
/** Proven gone: no identity to watch, or ps answered with no process or another generation. */
function ownerGone(identity) {
 if (!identity) return true;
 const pid = pidOf(identity);
 if (pid === undefined) return true;
 const now = observe(pid);
 return now !== undefined && now !== identity;
}
module.exports = { processIdentity, ownerAlive, ownerGone };
