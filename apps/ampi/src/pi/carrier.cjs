// AmPi carrier seam: the one interface through which the Host agent (remote-agent.cjs) and Pi Team Bright reach
// the terminal carrier that hosts Pi Sessions. Types: carrier.d.cts. Implementation on `dev/rex`: carrier-rex.cjs.
//
// Scope: groups (Rex sessions), windows (tabs) and targets (panes/blocks), their processes, the program status a
// program reports about itself (OSC 7501), its resume record (OSC 7577), the screen, input, create/label/close, and
// one change stream. Nothing here knows about Pi Sessions, agents or Herdr; the caller joins targets to Sessions from
// pi-hc-control descriptors (plan D1).
//
// Contract (every method is async and rejects only with a CarrierError):
//   identity()                    -> {carrier, server, version, apiRevision}. For a carrier on the server's own
//                                    machine, server is the exact REX_SERVER string programs in its targets see.
//                                    Remote addresses differ in form (https host vs the server's socket), so joins
//                                    compare with sameServer(a, b), never with ===. One exception, see SERVER JOIN
//                                    below: a side that is a host label, not an address, may count as a match.
//   layout()                      -> [{id, label, windows:[{id, label, targets:[{id, label, rect}]}]}]
//                                    groups, windows and targets in the carrier's order; rect is {x, y, width, height}
//                                    as fractions (0..1) of the window, or null when the target is not tiled
//   target(id)                    -> {id, group, window, label, exists}; an unknown id resolves {id, exists:false,
//                                    group:null, window:null, label:null}, never not_found
//   process(id)                   -> {shellPid, foreground:{pid, name, argv0, cwd} | null, shellOwnsForeground}
//   programStatus(id)             -> {app, state, kind?, msg?, since?} | null when the program reports nothing.
//                                    null means unknown, never idle: take activity from elsewhere (pi-hc-control).
//                                    done and error persist until the program's next report.
//                                    state: idle | working | done | blocked | error; kind (blocked): permission |
//                                    question | auth; since: epoch ms when the carrier says so
//   resume(id)                    -> {command: argv[], app?, owner: {pid, name} | null} | null before the program
//                                    reported one (Pi: after the first message). The command can hold secrets: never
//                                    log it, and never forward it across the hub protocol; extract the Session UUID
//                                    and drop the rest. owner is the process the record belongs to. The record can
//                                    outlive it: Rex 1.0.1 keeps an exited owner's record for a grace period (seen:
//                                    still there 300 ms after the exit, gone after 3 s) while another process may
//                                    already hold the foreground. So a caller that acts on a record (keys, a
//                                    Session binding) must first check resumeOwnsForeground(record, process(id)).
//                                    A null owner never passes.
//   screen(id, {tailLines?})      -> {text, alternate, lines}: the trimmed last tailLines rows (all when omitted) and
//                                    whether the target shows the alternate screen (then text is the visible page only)
//   type(id, text)                -> undefined; the exact text, no newline added
//   keys(id, names)               -> undefined; key names in order: enter, esc, tab, backspace, ctrl+c, alt+enter, ...
//   runLine(id, line, {waitMs?})  -> undefined; type the line and press enter. The shell must own the foreground:
//                                    busy otherwise, after waiting up to waitMs (default 0) for a starting shell
//   create(opts)                  -> target id. opts: {beside?, direction?: right|down|left|up, ratio?, group?, cwd?,
//                                    env?, label?, focus?: false, command?: string[]}. beside splits that target (ratio:
//                                    the new target's share of the split, 0 < ratio < 1, default 0.5); else group
//                                    opens a new window in that group; else a new group named by label is created.
//                                    command runs in place of the login shell; omit it to get a shell for runLine.
//                                    Once the target exists, create resolves with its id: a later step (a label the
//                                    carrier applies after the target exists) that fails never rejects create,
//                                    because a rejection would read as "nothing was made" while a target runs. Such
//                                    a label is best effort: read target(id).label when it matters. A label the
//                                    carrier refuses up front (see label) rejects with refused before any effect.
//   label(id, text)               -> undefined. text: at most 128 characters, no control characters, else refused
//                                    (Rex checks this before any effect, also for create's label). The carrier
//                                    trims it; an empty text restores the carrier's default label.
//   close(id)                     -> undefined; an already closed target resolves too (idempotent). close never
//                                    removes the target's group: closing its last target leaves an empty group.
//                                    A carrier that cannot keep an empty group rejects with refused instead.
//   events(onEvent, onState?)     -> unsubscribe(): one stream for all groups, re-subscribed on exit with backoff.
//                                    onEvent gets a CarrierEvent (EVENT_TYPES); after every (re)subscribe it gets
//                                    {type:'resync'}: events may have been missed, so re-read layout()/programStatus().
//                                    onState(state) reports 'connected' | 'reconnecting' | 'closed'.
// State waits (prompt accepted, agent ready) are built on events() + programStatus(), never on screen polling.
//
// Errors: CarrierError {code, message, detail?}; code is one of ERROR_CODES:
//   unreachable  the carrier server or its CLI cannot be reached (never a silent fallback to another server)
//   not_found    the target, window or group does not exist (methods other than target() and close())
//   busy         the target cannot take the request now (for example runLine while a program owns the foreground)
//   refused      the carrier refused the request (invalid argument, permission, unsupported on this version)
//   unknown      anything else; detail keeps the raw evidence
//
// Zero dependencies beyond Node built-ins, so the Host can ship this file inline with remote-agent.cjs.
'use strict';

const ERROR_CODES = Object.freeze(['unreachable', 'not_found', 'busy', 'refused', 'unknown']);

const METHODS = Object.freeze([
	'identity', 'layout', 'target', 'process', 'programStatus', 'resume', 'screen',
	'type', 'keys', 'runLine', 'create', 'label', 'close', 'events',
]);

const PROGRAM_STATES = Object.freeze(['idle', 'working', 'done', 'blocked', 'error']);

// CarrierEvent.type values. Every event names the target or group it concerns by carrier id.
//   target_created {target, group, window?}       a target appeared (also when it moved in from another group)
//   target_closed  {target, group}                a target left a group (closed, or moved out: check target())
//   program_status {target, status}               status is programStatus()'s value (null when cleared)
//   process        {target}                       the foreground process changed; read process()
//   exited         {target, exitCode?}            the target's child process exited
//   layout         {group}                        windows or placements changed in group; read layout()
//   group_created  {group, label?}
//   group_closed   {group}
//   resync         {}                             the stream (re)connected; earlier events may be missing
const EVENT_TYPES = Object.freeze([
	'target_created', 'target_closed', 'program_status', 'process', 'exited', 'layout',
	'group_created', 'group_closed', 'resync',
]);

class CarrierError extends Error {
	/** @param {string} code @param {string} message @param {unknown} [detail] */
	constructor(code, message, detail) {
		super(message);
		this.name = 'CarrierError';
		this.code = ERROR_CODES.includes(code) ? code : 'unknown';
		if (detail !== undefined) this.detail = detail;
	}
}

const isCarrierError = (e) => e instanceof CarrierError || (!!e && typeof e === 'object' && e.name === 'CarrierError' && ERROR_CODES.includes(e.code));

// SERVER JOIN. A caller joins a target a program reported (its REX_SERVER) to the server it reaches (identity().server)
// with sameServer. A caller may treat a side that is not an address, such as a host label (`devbox`) or a missing value,
// as "no evidence" and accept the target (remote-agent.cjs onServer does). That is safe only because two more facts
// hold: Rex target ids are UUIDv7 block ids, so an id from another server does not name a target on this one, and the
// caller checks target(id).exists on the server it reaches before it acts. A carrier whose target ids can collide
// across servers must not be joined this way.

/**
 * True when two carrier server addresses name the same server. Pure. Normalizes: percent-encoding, a bare absolute
 * path vs unix://<path>, a trailing slash, the case of scheme and host, and default ports (http 80, https 443).
 * 'local' equals only 'local'; resolve it through identity() first.
 * @param {string} a @param {string} b
 */
function sameServer(a, b) {
	if (typeof a !== 'string' || typeof b !== 'string') return false;
	return normalizeServer(a) === normalizeServer(b);
}

function normalizeServer(raw) {
	let s = raw.trim();
	if (s.startsWith('/')) s = `unix://${s}`;
	const m = /^([a-zA-Z][a-zA-Z0-9+.-]*):\/\/(.*)$/.exec(s);
	if (!m) return safeDecode(s);
	const scheme = m[1].toLowerCase();
	let rest = m[2];
	if (scheme === 'unix') return `unix://${safeDecode(rest).replace(/\/+$/, '')}`;
	const slash = rest.indexOf('/');
	let host = (slash < 0 ? rest : rest.slice(0, slash)).toLowerCase();
	let pathPart = slash < 0 ? '' : safeDecode(rest.slice(slash)).replace(/\/+$/, '');
	const port = { http: '80', https: '443', ws: '80', wss: '443' }[scheme];
	if (port && host.endsWith(`:${port}`)) host = host.slice(0, -(port.length + 1));
	return `${scheme}://${host}${pathPart}`;
}

function safeDecode(s) {
	try { return decodeURIComponent(s); } catch { return s; }
}

/**
 * True when a resume record belongs to the target's foreground process now. Pure. The record's owner must match the
 * foreground of process(id) by pid and by name (pids are reused; Rex reports both the same way). A missing owner, an
 * empty name or a missing foreground never passes.
 * @param {{owner?: {pid: number, name: string} | null} | null | undefined} record
 * @param {{foreground?: {pid: number, name: string} | null} | null | undefined} proc
 */
function resumeOwnsForeground(record, proc) {
	const owner = record?.owner, fg = proc?.foreground;
	if (!owner || !fg || !Number.isInteger(owner.pid) || !owner.name) return false;
	return owner.pid === fg.pid && owner.name === fg.name;
}

/** Throws unless value implements every interface method; returns it. */
function assertCarrier(value) {
	const missing = METHODS.filter((m) => typeof value?.[m] !== 'function');
	if (missing.length) throw new TypeError(`carrier is missing ${missing.join(', ')}`);
	return value;
}

module.exports = { ERROR_CODES, METHODS, PROGRAM_STATES, EVENT_TYPES, CarrierError, isCarrierError, assertCarrier, sameServer, resumeOwnsForeground };
