// A fake `rex` CLI for the carrier contract tests (test/carrier-rex-contract.test.ts) and any test that drives
// carrier-rex.cjs. It answers the commands carrier-rex.cjs runs, with Rex 1.0.1's JSON shapes and exit codes
// (rc 2 usage, rc 3 not found, rc 4 no server), from one state file. Synthetic data only.
//
// Run through a shim (test/fake-rex.ts writes one): `#!<node>` + `require(<this file>).main()`.
// Environment:
//   FAKE_REX_STATE   state file (JSON; created on first use)
//   FAKE_REX_LOG     optional: one {argv, env:{REX_BLOCK, REX_SERVER}} record per run
//   FAKE_REX_EVENTS  raw event log the mutating commands append to and `events --all --json` follows
//
// The terminal is a tiny shell emulation, enough for the contract: a line ending in "\r" runs
//   echo WORDS           prints WORDS without double quotes, $NAME expanded from the block's env (REX_SERVER and
//                        REX_BLOCK are set as on a real server)
//   printf '...7501;k=v:k=v...'   sets the OSC 7501 program status record (msg is base64, as in the protocol)
//   sh -c '...7577;...argv=B64,B64...; sleep N'   a foreground `bash` (macOS sh) that reports an OSC 7577 resume
//                        record it owns; as on Rex 1.0.1 the record outlives its owner (the grace after an exit)
//   sleep N              a foreground program (`sleep`) until ctrl+c
//   fake-fg NAME [alt]   a foreground program NAME, on the alternate screen with `alt`, until ctrl+c
// A new block's shell is still starting (foreground `startup`) for FAKE_REX_SHELL_STARTUP_MS (default 0).
// Labels: as on Rex 1.0.1, every label (new, window new, split --label, block rename) is checked before any effect:
// more than 128 characters or a control character is rc 2. Rename trims; an empty label restores `Block <8 hex>`.
// New windows get Rex's default label `Window <last 8 id characters>`.
// Test-only commands: `__fake resume -b B JSON` sets resume records; `__fake drop-streams` ends every events stream;
// `__fake down` / `__fake up` take the server away and back; `__fake fail rename` makes the next `block rename`
// fail as a lost connection does (rc 1).
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { replaceFile, appendRecord } = require('../fixture-files.cjs');

const ENDPOINT = 'unix:///fake/rex/server.sock';
const KEYS = new Set(['enter', 'esc', 'escape', 'tab', 'backspace', 'space', 'up', 'down', 'left', 'right', 'home', 'end', 'pageup', 'pagedown', 'delete']);
const validKey = (k) => KEYS.has(k) || /^(ctrl|alt|shift|cmd|super)(\+(ctrl|alt|shift|cmd|super))*\+([a-z0-9]|enter|esc|tab|backspace|space|up|down|left|right)$/.test(k) || /^f([1-9]|1[0-2])$/.test(k) || /^[a-z0-9]$/.test(k);

function fail(rc, message) {
	process.stderr.write(`Error: ${message}\n`);
	process.exit(rc);
}
const out = (value) => process.stdout.write(JSON.stringify(value) + '\n');

// Rex's label rule (observed on 1.0.1): at most 128 characters, no control characters.
function checkLabel(label) {
	if (label === undefined || label === true) return;
	if ([...String(label)].length > 128) fail(2, 'label must be at most 128 characters');
	const ctrl = /[\u0000-\u001f\u007f-\u009f]/.exec(String(label));
	if (ctrl) fail(2, `label contains control character U+${ctrl[0].charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}`);
}
// Rex's default labels end with the last 8 hex digits of the id; the fake's ids end with their sequence number.
const idTail = (id) => String(id).replace(/-/g, '').slice(-8);

function load(file) {
	if (!fs.existsSync(file)) return { seq: 0, pid: 1000, streamGeneration: 0, down: false, hosts: {}, sessions: [], blocks: {} };
	return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function main(argv = process.argv.slice(2), env = process.env) {
	const stateFile = env.FAKE_REX_STATE;
	if (!stateFile) fail(2, 'FAKE_REX_STATE is not set');
	if (env.FAKE_REX_LOG) appendRecord(env.FAKE_REX_LOG, { argv, env: { REX_BLOCK: env.REX_BLOCK ?? null, REX_SERVER: env.REX_SERVER ?? null } });
	const state = load(stateFile);
	const save = () => replaceFile(stateFile, JSON.stringify(state));
	const eventsFile = env.FAKE_REX_EVENTS || `${stateFile}.events.jsonl`;
	const emit = (session, type, payload) => appendRecord(eventsFile, { type: 'session_event', payload: { session_id: session, event: { type, payload } } });
	const blockEvent = (b, name, payload) => emit(state.blocks[b].session, 'block_event', { block_id: b, creator_name: 'com.superlogical.terminal', name, payload });
	const id = (kind) => `${kind}:fake-${String(++state.seq).padStart(4, '0')}`;

	// Global flags.
	let server = null, autostart = true;
	const args = [];
	for (let i = 0; i < argv.length; i++) {
		const a = argv[i];
		if (a === '--') { args.push(...argv.slice(i)); break; }
		if (a === '-S' || a === '--server') server = argv[++i];
		else if (a.startsWith('--autostart=')) autostart = a.endsWith('=true');
		else if (a.startsWith('--timeout=')) { /* accepted */ }
		else args.push(a);
	}
	const [cmd, sub] = args;
	const target = server ?? ENDPOINT;
	const known = target === ENDPOINT || Object.hasOwn(state.hosts, target);
	if (cmd !== '__fake' && autostart) fail(2, 'the fake rex never autostarts; pass --autostart=false');
	if (cmd !== '__fake' && (!known || state.down)) fail(4, `no Rex server is running at ${target.replace(/^unix:\/\//, '')}, and autostart is disabled`);

	// Flag parsing for one command: returns {flags, positional, command}.
	function parse(rest, withValue) {
		const flags = { env: [] }, positional = [];
		let command = [];
		for (let i = 0; i < rest.length; i++) {
			const a = rest[i];
			if (a === '--') { command = rest.slice(i + 1); break; }
			const eq = a.indexOf('=');
			const name = a.startsWith('--') ? (eq > 0 ? a.slice(2, eq) : a.slice(2)) : a.startsWith('-') && a.length === 2 ? a.slice(1) : null;
			if (name === null) { positional.push(a); continue; }
			const value = eq > 0 && a.startsWith('--') ? a.slice(eq + 1) : withValue.has(name) ? rest[++i] : true;
			if (!withValue.has(name) && !['json', 'focus', 'keep-open', 'all', 'trim', 'unwrap', 'wait'].includes(name)) fail(2, `unknown flag: ${a}`);
			if (name === 'env') flags.env.push(value); else flags[name] = value;
		}
		return { flags, positional, command };
	}
	const blockOf = (b) => {
		if (!b || !state.blocks[b]) fail(3, `block target "${b}" not found`);
		return state.blocks[b];
	};
	const sessionOf = (s) => {
		const found = state.sessions.find((x) => x.id === s || x.label === s) || (state.blocks[s] && state.sessions.find((x) => x.id === state.blocks[s].session));
		if (!found) fail(3, `session target "${s}" not found`);
		return found;
	};
	const windowOf = (b) => sessionOf(state.blocks[b].session).windows.find((w) => w.id === state.blocks[b].window);

	function newBlock(session, window, { label, cwd, env: vars, command, initial }) {
		const b = id('block');
		const startup = Number(env.FAKE_REX_SHELL_STARTUP_MS || 0);
		const shellPid = ++state.pid;
		state.blocks[b] = {
			session, window, label: label || 'shell', cwd: cwd || '/fake/home', env: { REX_SERVER: ENDPOINT, REX_BLOCK: b, ...Object.fromEntries((vars || []).map((kv) => [kv.slice(0, kv.indexOf('=')), kv.slice(kv.indexOf('=') + 1)])) },
			screen: ['fake shell', '$'], alternate: false, shellPid, fg: command?.length ? { name: path.basename(command[0]), argv0: command[0] } : null, fgPid: command?.length ? ++state.pid : null,
			startupUntil: startup ? Date.now() + startup : 0, status: null, resume: [], input: '',
		};
		// As on Rex 1.0.1, a new session's first block comes with session_created only, not block_created.
		if (!initial) emit(session, 'block_created', { block_id: b });
		return b;
	}
	function closeBlock(b) {
		const blk = state.blocks[b];
		const s = sessionOf(blk.session);
		const w = s.windows.find((x) => x.id === blk.window);
		w.layout = removeFromTree(w.layout, b);
		delete state.blocks[b];
		emit(s.id, 'block_closed', { block_id: b });
		if (!w.layout) {
			s.windows = s.windows.filter((x) => x !== w);
			emit(s.id, 'window_closed', { window_id: w.id });
		}
		emit(s.id, 'session_view_changed', { revision: state.seq });
	}
	function removeFromTree(node, b) {
		if (!node) return null;
		if (node.block_id) return node.block_id === b ? null : node;
		const before = removeFromTree(node.split.before, b), after = removeFromTree(node.split.after, b);
		if (!before) return after;
		if (!after) return before;
		return { split: { ...node.split, before, after } };
	}
	// share: the new block's part of the split; Rex's split ratio is the `before` side's part.
	function insertBeside(node, anchor, b, dir, share) {
		if (!node) return null;
		if (node.block_id) {
			if (node.block_id !== anchor) return node;
			const vertical = dir === 'below' || dir === 'above', first = dir === 'left' || dir === 'above';
			const fresh = { block_id: b };
			return { split: { split_id: id('split'), direction: vertical ? 'vertical' : 'horizontal', ratio: first ? share : 1 - share, before: first ? fresh : node, after: first ? node : fresh } };
		}
		return { split: { ...node.split, before: insertBeside(node.split.before, anchor, b, dir, share), after: insertBeside(node.split.after, anchor, b, dir, share) } };
	}
	function withRects(node, rect) {
		if (!node) return null;
		if (node.block_id) return { rect, block_id: node.block_id };
		const [x, y, w, h] = rect, r = node.split.ratio;
		const vertical = node.split.direction === 'vertical';
		const a = vertical ? [x, y, w, h * r] : [x, y, w * r, h];
		const c = vertical ? [x, y + h * r, w, h * (1 - r)] : [x + w * r, y, w * (1 - r), h];
		return { rect, split: { ...node.split, before: withRects(node.split.before, a), after: withRects(node.split.after, c) } };
	}
	const treeBlocks = (node, acc = []) => (node ? (node.block_id ? acc.push(node.block_id) : (treeBlocks(node.split.before, acc), treeBlocks(node.split.after, acc)), acc) : acc);

	function processReply(blk) {
		const shell = { pid: blk.shellPid, user: 'synthetic', name: 'zsh', path: '/bin/zsh', invoked_path: '/bin/zsh', argv0: '-zsh', cwd: blk.cwd };
		const login = { pid: blk.shellPid - 0.5 | 0, user: 'root', name: 'login', path: '/usr/bin/login' };
		const starting = blk.startupUntil && Date.now() < blk.startupUntil;
		const fg = starting ? { pid: blk.shellPid + 100000, name: 'startup', argv0: 'startup', cwd: blk.cwd } : blk.fg ? { pid: blk.fgPid, name: blk.fg.name, argv0: blk.fg.argv0, cwd: blk.cwd } : null;
		return fg ? { last_exit: null, child: login, foreground: fg, ancestors: [shell, login], home: '/fake/home' } : { last_exit: null, child: login, foreground: shell, ancestors: [login], home: '/fake/home' };
	}
	function runShellLine(b, line) {
		const blk = state.blocks[b];
		blk.screen.push(`$ ${line}`);
		const words = line.trim().split(/\s+/);
		if (words[0] === 'echo') blk.screen.push(words.slice(1).join(' ').replace(/"/g, '').replace(/\$([A-Za-z_][A-Za-z0-9_]*)/g, (_, n) => blk.env[n] ?? ''));
		else if (line.includes('7501;')) {
			const body = /7501;([^\\'"\x1b\x07]*)/.exec(line)?.[1] || '';
			const fields = Object.fromEntries(body.split(':').map((kv) => [kv.slice(0, kv.indexOf('=')), kv.slice(kv.indexOf('=') + 1)]));
			if (fields.state === 'clear') { blk.status = null; blockEvent(b, 'program_status_removed', { ids: [''], reason: 'clear' }); }
			else {
				const record = { state: fields.state, ...(fields.kind ? { kind: fields.kind } : {}), ...(fields.app ? { app: fields.app, effective_app: fields.app } : {}), ...(fields.msg ? { msg: Buffer.from(fields.msg, 'base64').toString('utf8') } : {}), updated_at: new Date().toISOString(), owner: { pid: blk.shellPid, name: 'zsh' } };
				blk.status = record;
				blockEvent(b, 'program_status_changed', { id: '', record, reason: 'report' });
			}
		} else if (line.includes('7577;') && words[0] === 'sh') {
			// A foreground sh (bash on macOS) that reports a resume record it owns, then sleeps.
			const argv = (/argv=([A-Za-z0-9+/=,]*)/.exec(line)?.[1] || '').split(',').map((p) => Buffer.from(p, 'base64').toString('utf8'));
			blk.fg = { name: 'bash', argv0: 'sh' };
			blk.fgPid = ++state.pid;
			blk.resume = [{ owner: { pid: blk.fgPid, name: 'bash' }, program: path.basename(argv[0] || ''), command: argv, cwd: blk.cwd, reported_at: new Date().toISOString(), chosen: true, untrusted_reason: 'no_rule' }];
			blockEvent(b, 'process_changed', { generation: state.seq });
			return;
		} else if (words[0] === 'sleep' || words[0] === 'fake-fg') {
			const name = words[0] === 'sleep' ? 'sleep' : words[1] || 'program';
			blk.fg = { name, argv0: name };
			blk.fgPid = ++state.pid;
			if (words[0] === 'fake-fg' && words[2] === 'alt') { blk.alternate = true; blk.altScreen = [`${name} screen`]; }
			blockEvent(b, 'process_changed', { generation: state.seq });
			return;
		} else if (words[0]) blk.screen.push(`zsh: command not found: ${words[0]}`);
		blk.screen.push('$');
	}
	function typeInto(b, data) {
		const blk = state.blocks[b];
		for (const ch of data) {
			if (ch === '\r' || ch === '\n') {
				const line = blk.input; blk.input = '';
				if (!blk.fg) { blk.screen.pop(); runShellLine(b, line); }
			} else blk.input += ch;
		}
		if (blk.input && !blk.fg) blk.screen[blk.screen.length - 1] = `$ ${blk.input}`;
	}

	if (cmd === '__fake') return fake(sub, args.slice(2));
	// As on a real server, every CLI connection shows on the --all stream; `events` itself prints nothing until then.
	if (cmd !== 'events') {
		const client = `client:fake-${process.pid}-${Date.now()}`;
		appendRecord(eventsFile, { type: 'client_joined', payload: { client: { client_id: client, info: { kind: 'cli', name: 'rex' } } } });
		process.on('exit', () => appendRecord(eventsFile, { type: 'client_left', payload: { client_id: client } }));
	}
	switch (cmd) {
		case 'whoami': return out({ principal: { kind: 'peer', transport: 'unix', display: 'uid 1000' }, account: 'synthetic', endpoint: ENDPOINT, rex_version: '1.0.1', api_revision: 31, exit_empty: false, session_count: state.sessions.length });
		case 'ls': return out({ sessions: state.sessions.map((s) => ({ session_id: s.id, label: s.label })) });
		case 'new': {
			const { flags, positional, command } = parse(args.slice(1), new Set(['c', 'cwd', 'env', 'window', 'shell']));
			checkLabel(positional[0]);
			const s = { id: id('session'), label: positional[0] || `fake-session-${state.seq}`, windows: [] };
			state.sessions.push(s);
			const wid = id('window');
			const w = { id: wid, label: flags.window || `Window ${idTail(wid)}` };
			s.windows.push(w);
			const b = newBlock(s.id, w.id, { cwd: flags.c || flags.cwd, env: flags.env, command, initial: true });
			w.layout = { block_id: b };
			save();
			appendRecord(eventsFile, { type: 'session_created', payload: { session: { session_id: s.id, label: s.label } } });
			return out({ session_id: s.id, initial_windows: [{ window_id: w.id, block_ids: [b], revision: state.seq }] });
		}
		case 'window': {
			if (sub !== 'new') fail(2, `unknown command "${sub}" for "rex window"`);
			const { flags, positional, command } = parse(args.slice(2), new Set(['s', 'session', 'c', 'cwd', 'env', 'shell']));
			checkLabel(positional[0]);
			const s = sessionOf(flags.s || flags.session);
			const wid = id('window');
			const w = { id: wid, label: positional[0] || `Window ${idTail(wid)}` };
			s.windows.push(w);
			emit(s.id, 'window_created', { window_id: w.id, label: w.label });
			const b = newBlock(s.id, w.id, { cwd: flags.c || flags.cwd, env: flags.env, command });
			w.layout = { block_id: b };
			emit(s.id, 'session_view_changed', { revision: state.seq });
			save();
			return out({ window_id: w.id, block_ids: [b], revision: state.seq });
		}
		case 'split': {
			const { flags, command } = parse(args.slice(1), new Set(['b', 'block', 'split', 'ratio', 's', 'session', 'w', 'window', 'c', 'cwd', 'env', 'label', 'shell']));
			checkLabel(flags.label);
			const anchor = flags.b || flags.block;
			const a = blockOf(anchor);
			const dir = flags.split || 'right';
			if (!['right', 'left', 'above', 'below'].includes(dir)) fail(2, `invalid direction "${dir}"`);
			const b = newBlock(a.session, a.window, { label: flags.label, cwd: flags.c || flags.cwd, env: flags.env, command });
			const w = windowOf(b);
			const pct = flags.ratio === undefined ? 50 : Number(flags.ratio);
			if (!Number.isInteger(pct) || pct < 1 || pct > 99) fail(2, `invalid ratio "${flags.ratio}"`);
			w.layout = insertBeside(w.layout, anchor, b, dir, pct / 100);
			emit(a.session, 'session_view_changed', { revision: state.seq });
			save();
			return out({ anchor_id: anchor, block_ids: [b], split_ids: [], revision: state.seq });
		}
		case 'api': {
			if (sub !== 'call') fail(2, `unknown command "${sub}" for "rex api"`);
			const { flags, positional } = parse(args.slice(2), new Set(['s', 'session']));
			const [method, raw] = positional;
			const input = raw === '-' ? JSON.parse(fs.readFileSync(0, 'utf8')) : JSON.parse(raw || '{}');
			const s = sessionOf(flags.s || flags.session);
			if (method === 'session.view') {
				return out({ revision: state.seq, session_id: s.id, label: s.label, active_window_id: s.windows[0]?.id, windows: s.windows.map((w) => ({
					window_id: w.id, label: w.label, focused_block_id: treeBlocks(w.layout)[0],
					layers: [{ layer_id: `layer:${w.id}`, kind: 'tiled', bounds: [0, 0, 1, 1], layout: withRects(w.layout, [0, 0, 1, 1]), blocks: treeBlocks(w.layout).map((b) => ({ block_id: b, label: state.blocks[b].label, creator_name: 'com.superlogical.terminal', flavor: 'com.superlogical.terminal.shell' })) }],
				})) });
			}
			if (method === 'session.set_block_label') {
				const blk = blockOf(input.block_id);
				if (typeof input.label !== 'string') fail(2, 'invalid params: label');
				checkLabel(input.label);
				blk.label = input.label.trim() || `Block ${idTail(input.block_id)}`;
				emit(blk.session, 'session_view_changed', { revision: state.seq });
				save();
				return out({});
			}
			return fail(2, `unknown method ${method}`);
		}
		case 'session': {
			if (sub !== 'kill') fail(2, `unknown command "${sub}" for "rex session"`);
			for (const name of args.slice(2)) {
				const s = sessionOf(name);
				for (const b of Object.keys(state.blocks)) if (state.blocks[b].session === s.id) closeBlock(b);
				state.sessions = state.sessions.filter((x) => x !== s);
				appendRecord(eventsFile, { type: 'session_destroyed', payload: { session_id: s.id } });
			}
			save();
			return;
		}
		case 'block': {
			if (sub === 'inspect') {
				const b = args[2];
				const blk = blockOf(b);
				return out({ session_id: blk.session, block: { block_id: b, label: blk.label, creator_name: 'com.superlogical.terminal', flavor: 'com.superlogical.terminal.shell', placement: 'placed', window_id: blk.window }, api: {} });
			}
			if (sub === 'rename') {
				const { positional, command } = parse(args.slice(2), new Set(['s', 'session', 'w', 'window']));
				const words = [...positional, ...command];
				if (words.length !== 2) fail(2, 'the fake rex needs BLOCK and LABEL (no REX_BLOCK fallback)');
				const [b, label] = words;
				checkLabel(label);
				const blk = blockOf(b);
				if (state.failNext?.rename) { delete state.failNext.rename; save(); fail(1, 'connection reset by peer'); }
				blk.label = label.trim() || `Block ${idTail(b)}`;
				emit(blk.session, 'session_view_changed', { revision: state.seq });
				save();
				return;
			}
			if (sub === 'close') {
				for (const b of args.slice(2)) { blockOf(b); closeBlock(b); }
				save();
				return;
			}
			if (sub !== 'call') fail(2, `unknown command "${sub}" for "rex block"`);
			const { flags, positional } = parse(args.slice(2), new Set(['b', 'block', 's', 'session', 'w', 'window']));
			const b = flags.b || flags.block;
			if (!b) fail(2, 'the fake rex needs -b (no REX_BLOCK fallback)');
			const blk = blockOf(b);
			const [method, raw] = positional;
			const input = raw === '-' ? JSON.parse(fs.readFileSync(0, 'utf8')) : JSON.parse(raw || '{}');
			switch (method) {
				case 'process': return out(processReply(blk));
				case 'program_status': return out({ records: blk.status ? [blk.status] : [] });
				case 'program_resume_records': return out({ records: blk.resume });
				case 'modes': return out({ screen: blk.alternate ? 'alternate' : 'primary', modes: [] });
				case 'format': return out({ content: (blk.alternate ? blk.altScreen : blk.screen).join('\n'), ...(input.max_bytes ? { eof: true } : {}) });
				case 'write': {
					if (typeof input.data !== 'string') fail(2, 'invalid params: data');
					typeInto(b, input.data);
					save();
					return out({ bytes_written: Buffer.byteLength(input.data) });
				}
				default: return fail(2, `block has no method ${method}`);
			}
		}
		case 'send-key': {
			const { flags, positional } = parse(args.slice(1), new Set(['b', 'block', 's', 'session', 'w', 'window', 'action']));
			const b = flags.b || flags.block;
			if (!b) fail(2, 'the fake rex needs -b (no REX_BLOCK fallback)');
			const blk = blockOf(b);
			for (const k of positional) if (!validKey(k)) fail(2, `invalid key "${k}": unknown key "${k}"`);
			for (const k of positional) {
				if (k === 'ctrl+c' && blk.fg) {
					blk.fg = null; blk.fgPid = null; blk.alternate = false;
					blk.screen.push('^C', '$');
					blockEvent(b, 'process_changed', { generation: state.seq });
				} else if (k === 'enter') typeInto(b, '\r');
			}
			save();
			return;
		}
		case 'events': {
			const generation = state.streamGeneration;
			let offset = fs.existsSync(eventsFile) ? fs.statSync(eventsFile).size : 0;
			const timer = setInterval(() => {
				const now = load(stateFile);
				if (now.streamGeneration !== generation || now.down) { clearInterval(timer); process.exit(0); }
				if (!fs.existsSync(eventsFile)) return;
				const size = fs.statSync(eventsFile).size;
				if (size <= offset) return;
				const fd = fs.openSync(eventsFile, 'r');
				const buf = Buffer.alloc(size - offset);
				fs.readSync(fd, buf, 0, buf.length, offset);
				fs.closeSync(fd);
				const text = buf.toString('utf8');
				const end = text.lastIndexOf('\n') + 1;
				offset += Buffer.byteLength(text.slice(0, end));
				process.stdout.write(text.slice(0, end));
			}, 20);
			return;
		}
		default: return fail(2, `unknown command "${cmd}" for "rex"`);
	}

	function fake(what, rest) {
		if (what === 'drop-streams') state.streamGeneration++;
		else if (what === 'down') state.down = true;
		else if (what === 'up') state.down = false;
		else if (what === 'fail') (state.failNext ??= {})[rest[0]] = true;
		else if (what === 'resume') {
			const blk = blockOf(rest[1]);
			blk.resume = JSON.parse(rest[2]);
		} else fail(2, `unknown __fake ${what}`);
		save();
	}
}

module.exports = { main, ENDPOINT };
if (require.main === module) main();
