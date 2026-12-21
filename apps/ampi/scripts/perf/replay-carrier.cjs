// A read-only carrier replay for AmPi perf runs: implements the carrier seam (src/pi/carrier.cjs) over the answers
// fixture.mjs recorded into carrier.json beside this file. Every write is refused, so a perf run never types into,
// creates or closes a real target. The Host agent loads it through `cfg.carrierModule`.
//
// carrier.json: { identity, layout, targets: { [id]: { status, resume } } }
//   layout   the recorded layout() answer
//   status   the recorded programStatus() answer (null: the program reported nothing)
//   resume   { command: ['pi', '--session', <frozen file>], app: 'pi' } or null. fixture.mjs keeps only the frozen
//            Session path, never the recorded command, because a resume command can hold secrets.
// fixture.mjs copies this file and carrier.cjs into the fixture's carrier/ directory, so a fixture outlives the
// checkout that made it.
'use strict';
const fs = require('fs');
const path = require('path');
const { CarrierError } = require('./carrier.cjs');

function createCarrier() {
  const data = JSON.parse(fs.readFileSync(path.join(__dirname, 'carrier.json'), 'utf8'));
  const located = new Map();
  for (const g of data.layout) for (const w of g.windows) for (const t of w.targets) located.set(t.id, { group: g.id, window: w.id, label: t.label });
  const need = (id) => {
    if (!located.has(id)) throw new CarrierError('not_found', `no target ${id} in the perf replay`);
    return data.targets[id] ?? { status: null, resume: null };
  };
  const refuse = (verb) => async () => { throw new CarrierError('refused', `the perf replay is read-only (${verb})`); };
  return {
    kind: 'perf-replay',
    async identity() { return data.identity; },
    async layout() { return data.layout; },
    async target(id) {
      const at = located.get(id);
      return at ? { id, ...at, exists: true } : { id, group: null, window: null, label: null, exists: false };
    },
    async process(id) {
      const pi = need(id).status?.app === 'pi';
      return { shellPid: null, foreground: pi ? { pid: null, name: 'node', argv0: 'pi', cwd: null } : null, shellOwnsForeground: false };
    },
    async programStatus(id) { return need(id).status; },
    async resume(id) { return need(id).resume; },
    async screen(id) { need(id); return { text: '', alternate: false, lines: 0 }; },
    type: refuse('type'), keys: refuse('keys'), runLine: refuse('runLine'), create: refuse('create'), label: refuse('label'), close: refuse('close'),
    // Nothing changes in a replay: one resync, then silence.
    events(onEvent, onState) {
      let on = true;
      setImmediate(() => { if (on) { onState?.('connected'); onEvent({ type: 'resync' }); } });
      return () => { on = false; onState?.('closed'); };
    },
  };
}

module.exports = { createCarrier };
