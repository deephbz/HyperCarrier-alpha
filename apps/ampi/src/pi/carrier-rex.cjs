// AmPi carrier seam implemented with the Superlogical Rex CLI (contract: carrier.cjs; types: carrier-rex.d.cts).
//
// Every call runs the absolute `rex` binary with an explicit `-S <server>` and `--autostart=false`, and a child
// environment without REX_BLOCK and REX_SERVER, so no call can reach another server or default to "this pane".
// server 'local' is resolved once, through `rex whoami --json`, to the local endpoint address and pinned from then on.
//
// Carrier nouns on Rex: group = Rex session, window = Rex window (tab), target = Rex block (pane). Block IDs are
// stable across moves, cross-session transfer and restored restarts; they change when a restart skips restore.
//
// Mapping (Rex 1.0.1 / API revision 31 on the Mac; 1.0.2 / 32 has the same methods):
//   identity      whoami --json
//   layout        ls --json; api call -s S session.view {} per session (rect = layout tree rect: window fractions)
//   target        block inspect B --json (rc 3 -> exists:false)
//   process       block call -b B process (on macOS the child is `login`; the shell is the process below it)
//   programStatus block call -b B program_status (OSC 7501; the root record id "" wins)
//   resume        block call -b B program_resume_records (OSC 7577; the chosen record wins; its command may hold
//                 secrets, so never log it; owner {pid, name} passes through for resumeOwnsForeground)
//   screen        block call -b B modes (.screen) + format {format:text, trim:true}, paged through blob_read
//   type / runLine block call -b B write - (JSON on stdin; runLine appends "\r" in the same write)
//   keys          send-key -b B NAME...
//   create        split -b BESIDE --split DIR [--ratio PCT] | window new -s GROUP | new LABEL, all --json --focus=false where offered
//   label         block rename -- B LABEL (the documented command; Rex 1.0.1 also resolves `api call -s B` for a block
//                 id, but its help promises only a session id or label)
//   close         block close B (rc 3 counts as closed)
//   events        events --all --json, one long-lived child, respawned with backoff; 'connected' + resync follow
//                 the first line the stream delivers (bounded whoami probes make one: each CLI call is a
//                 client_joined event)
//
// Options: createRexCarrier({server, bin?, timeoutMs?, env?, execFile?, spawn?})
//   server     required: a Rex host label (for example a label from `rex hosts`), a server address, or 'local'
//   bin        absolute path to rex; default $REX_BIN, else $REX_BIN_DIR/rex, PATH, the macOS app bundle, /usr/bin.
//              A named binary (bin or $REX_BIN) that is not executable is unreachable; it never falls back to a search.
//   timeoutMs  per non-streaming call (default 15000; rex's own --timeout gets the same bound)
//   env        base environment for rex children (default process.env); REX_BLOCK and REX_SERVER are always removed
'use strict';

const cp = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { CarrierError, PROGRAM_STATES } = require('./carrier.cjs');

const MAC_BUNDLE_REX = path.join('Library', 'Application Support', 'com.superlogical.rex', 'RexServer', 'Versions', 'Current', 'Rex Server.app', 'Contents', 'MacOS', 'rex');
const SHELLS = new Set(['sh', 'bash', 'zsh', 'fish', 'dash', 'ksh', 'mksh', 'tcsh', 'csh', 'nu', 'xonsh', 'elvish', 'ash', 'busybox']);
const DIRECTIONS = { right: 'right', left: 'left', down: 'below', up: 'above', below: 'below', above: 'above' };
const KEY_NAME = /^[a-z0-9+\-_.[\]\\/;',`=]+$/i;
const PAGE_BYTES = 256 * 1024;
const SHELL_POLL_MS = 100;

const isExecutable = (file) => { try { fs.accessSync(file, fs.constants.X_OK); return fs.statSync(file).isFile(); } catch { return false; } };

/** The absolute rex binary: explicit, $REX_BIN, $REX_BIN_DIR, PATH, then the known install places; null when none. */
// A named binary (explicit, then $REX_BIN) is the only candidate: a wrong path is an error, not a search.
function findRexBin(env = process.env, explicit) {
	const named = explicit || env.REX_BIN;
	if (named) return path.isAbsolute(named) && isExecutable(named) ? named : null;
	const candidates = [env.REX_BIN_DIR && path.join(env.REX_BIN_DIR, 'rex')];
	for (const dir of String(env.PATH || '').split(path.delimiter)) if (dir && path.isAbsolute(dir)) candidates.push(path.join(dir, 'rex'));
	const home = env.HOME || os.homedir();
	if (home) candidates.push(path.join(home, MAC_BUNDLE_REX));
	candidates.push('/usr/bin/rex', '/usr/local/bin/rex', '/opt/homebrew/bin/rex');
	return candidates.find((file) => file && path.isAbsolute(file) && isExecutable(file)) || null;
}

/** Classify a failed rex run into a carrier error code (rc 3 not found, rc 4 no server, rc 2 usage). */
function classify(status, stderr, spawnError) {
	const text = String(stderr || '');
	if (spawnError) return spawnError.code === 'ENOENT' || spawnError.code === 'EACCES' ? 'unreachable' : spawnError.killed || spawnError.signal === 'SIGTERM' ? 'unreachable' : 'unknown';
	if (status === 3 || /\bnot found\b/i.test(text)) return 'not_found';
	if (status === 4 || /no Rex server|connecting to Rex server|failed to WebSocket dial|connection refused|deadline exceeded|i\/o timeout/i.test(text)) return 'unreachable';
	if (status === 2 || /\binvalid\b|unknown (flag|key|command)|required|too_large|not supported|unsupported|permission denied/i.test(text)) return 'refused';
	if (/\bbusy\b/i.test(text)) return 'busy';
	return 'unknown';
}

const firstLine = (text) => String(text || '').trim().split('\n')[0].replace(/^Error:\s*/, '');

function parseJson(stdout, what) {
	try { return JSON.parse(stdout); } catch { throw new CarrierError('unknown', `rex ${what}: output is not JSON`, { stdout: String(stdout).slice(0, 2000) }); }
}

/** The shell of a Rex terminal from its `process` reply: the child, or on macOS the process below `login`. */
function shellOf(reply) {
	const child = reply?.child || null, fg = reply?.foreground || null;
	const chain = [...(reply?.ancestors || [])].reverse();
	if (fg) chain.push(fg);
	if (!child) return chain[0] || null;
	const at = chain.findIndex((p) => p.pid === child.pid);
	if (child.name === 'login') return at >= 0 ? chain[at + 1] || null : chain.find((p) => p.name !== 'login') || null;
	return at >= 0 ? chain[at] : child;
}

const looksLikeShell = (p) => !!p && (SHELLS.has(String(p.name || '')) || SHELLS.has(String(p.argv0 || '').replace(/^-/, '').split('/').pop()));

function mapProcess(reply) {
	const shell = shellOf(reply);
	const fg = reply?.foreground;
	const foreground = fg ? { pid: fg.pid, name: fg.name || '', argv0: fg.argv0 ?? null, cwd: fg.cwd ?? null } : null;
	const shellPid = shell && looksLikeShell(shell) ? shell.pid : null;
	return { shellPid, foreground, shellOwnsForeground: !!foreground && shellPid !== null && foreground.pid === shellPid };
}

function mapStatusRecord(record) {
	if (!record || !PROGRAM_STATES.includes(record.state)) return null;
	const out = { app: record.effective_app || record.app || null, state: record.state };
	if (record.kind) out.kind = record.kind;
	if (record.msg) out.msg = record.msg;
	const since = Date.parse(record.updated_at || '');
	if (Number.isFinite(since)) out.since = since;
	return out;
}

function pickStatus(records) {
	const list = Array.isArray(records) ? records : [];
	return mapStatusRecord(list.find((r) => !r.id) || list[0]);
}

/** Targets of a layer's layout tree, in tree order, with their window-fraction rects. */
function layoutTargets(node, out = []) {
	if (!node || typeof node !== 'object') return out;
	if (node.block_id) {
		const [x, y, width, height] = Array.isArray(node.rect) ? node.rect : [];
		out.push({ id: node.block_id, rect: [x, y, width, height].every(Number.isFinite) ? { x, y, width, height } : null });
	}
	const split = node.split;
	if (split) { layoutTargets(split.before, out); layoutTargets(split.after, out); }
	for (const child of node.children || []) layoutTargets(child, out);
	return out;
}

// Rex names a window it was given no label for `Window <last 8 hex digits of its id>`. That says nothing to a reader,
// so the carrier reports such a window as unlabeled ('') and the caller shows its own fallback.
const isDefaultWindowLabel = (id, label) => typeof label === 'string' && typeof id === 'string'
	&& label.toLowerCase() === `window ${id.replace(/-/g, '').slice(-8).toLowerCase()}`;

function mapView(session, view) {
	const windows = (view?.windows || []).map((w) => {
		const labels = new Map(), targets = [];
		for (const layer of w.layers || []) for (const b of layer.blocks || []) labels.set(b.block_id, b.label || '');
		const seen = new Set();
		for (const layer of w.layers || []) {
			for (const t of layoutTargets(layer.layout)) if (!seen.has(t.id)) { seen.add(t.id); targets.push({ id: t.id, label: labels.get(t.id) ?? '', rect: t.rect }); }
			for (const b of layer.blocks || []) if (!seen.has(b.block_id)) { seen.add(b.block_id); targets.push({ id: b.block_id, label: b.label || '', rect: null }); }
		}
		return { id: w.window_id, label: isDefaultWindowLabel(w.window_id, w.label) ? '' : w.label || '', targets };
	});
	return { id: session.session_id, label: view?.label ?? session.label ?? '', windows };
}

const BACKOFF_MS = [250, 500, 1000, 2000, 5000];
const PROBE_MS = [300, 600, 1200, 2500, 5000];

function createRexCarrier(options = {}) {
	if (!options.server || typeof options.server !== 'string') throw new CarrierError('refused', 'createRexCarrier: server is required (a host label, an address, or "local")');
	const baseEnv = { ...(options.env || process.env) };
	delete baseEnv.REX_BLOCK;
	delete baseEnv.REX_SERVER;
	const timeoutMs = options.timeoutMs ?? 15000;
	const execFile = options.execFile || cp.execFile;
	const spawn = options.spawn || cp.spawn;
	const bin = findRexBin(baseEnv, options.bin);
	let address = options.server === 'local' ? null : options.server;
	let resolving = null;

	const noBin = () => new CarrierError('unreachable', 'rex binary not found (set REX_BIN to its absolute path)');

	/** One rex run without the -S prefix; rejects with a CarrierError. */
	function exec(args, { input, server } = {}) {
		if (!bin) return Promise.reject(noBin());
		const argv = [...(server ? ['-S', server] : []), '--autostart=false', `--timeout=${Math.max(1, Math.ceil(timeoutMs / 1000))}s`, ...args];
		return new Promise((resolve, reject) => {
			const child = execFile(bin, argv, { env: baseEnv, timeout: timeoutMs + 2000, maxBuffer: 128 * 1024 * 1024, encoding: 'utf8' }, (error, stdout, stderr) => {
				if (!error) return resolve(stdout);
				const status = typeof error.code === 'number' ? error.code : null;
				const code = classify(status, stderr, status === null ? error : null);
				reject(new CarrierError(code, `rex ${args[0]}${args[1] && !String(args[1]).startsWith('-') ? ' ' + args[1] : ''}: ${firstLine(stderr) || error.message}`, { status, stderr: String(stderr || '').slice(0, 2000) }));
			});
			if (input !== undefined) child.stdin?.end(input);
		});
	}

	async function serverAddress() {
		if (address) return address;
		resolving ??= exec(['whoami', '--json']).then((out) => {
			const endpoint = parseJson(out, 'whoami').endpoint;
			if (!endpoint) throw new CarrierError('unreachable', 'rex whoami named no endpoint for the local server');
			address = endpoint;
			return endpoint;
		}).finally(() => { resolving = null; });
		return resolving;
	}

	const rex = async (args, opts = {}) => exec(args, { ...opts, server: await serverAddress() });
	const rexJson = async (args, opts) => parseJson(await rex(args, opts), args.slice(0, 2).join(' '));
	const blockCall = (id, method, args) => args === undefined
		? rexJson(['block', 'call', '-b', id, method])
		: rexJson(['block', 'call', '-b', id, method, '-'], { input: JSON.stringify(args) });
	const requireId = (id) => {
		if (typeof id !== 'string' || !id) throw new CarrierError('refused', 'a target id is required');
		return id;
	};

	async function readScreenText(id) {
		const first = await blockCall(id, 'format', { format: 'text', trim: true, max_bytes: PAGE_BYTES });
		let text = String(first.content || '');
		if (first.id === undefined || first.eof === true) return text;
		let offset = Buffer.byteLength(text);
		for (let guard = 0; guard < 1024; guard++) {
			const part = await blockCall(id, 'blob_read', { id: first.id, offset, max_bytes: PAGE_BYTES });
			text += part.data || '';
			offset += Buffer.byteLength(part.data || '');
			if (part.eof || !part.data) break;
		}
		return text;
	}

	async function write(id, data) {
		await blockCall(requireId(id), 'write', { data });
	}

	const carrier = {
		kind: 'rex',

		async identity() {
			const who = await rexJson(['whoami', '--json']);
			return { carrier: 'rex', server: options.server === 'local' ? address : options.server, version: String(who.rex_version || ''), apiRevision: Number.isInteger(who.api_revision) ? who.api_revision : null };
		},

		async layout() {
			const { sessions = [] } = await rexJson(['ls', '--json']);
			const views = await Promise.all(sessions.map((s) => rexJson(['api', 'call', '-s', s.session_id, 'session.view', '{}']).catch((e) => {
				if (e.code === 'not_found') return null; // closed between ls and view
				throw e;
			})));
			return sessions.map((s, i) => views[i] && mapView(s, views[i])).filter(Boolean);
		},

		async target(id) {
			requireId(id);
			try {
				const reply = await rexJson(['block', 'inspect', id, '--json']);
				return { id: reply.block?.block_id || id, group: reply.session_id || null, window: reply.block?.window_id || null, label: reply.block?.label ?? null, exists: true };
			} catch (e) {
				if (e.code === 'not_found') return { id, group: null, window: null, label: null, exists: false };
				throw e;
			}
		},

		async process(id) {
			return mapProcess(await blockCall(requireId(id), 'process'));
		},

		async programStatus(id) {
			return pickStatus((await blockCall(requireId(id), 'program_status')).records);
		},

		async resume(id) {
			const records = (await blockCall(requireId(id), 'program_resume_records')).records || [];
			const record = records.find((r) => r.chosen) || records.at(-1);
			if (!record || !Array.isArray(record.command) || record.command.length === 0) return null;
			const owner = record.owner;
			const out = { command: record.command.map(String), owner: owner && Number.isInteger(owner.pid) ? { pid: owner.pid, name: String(owner.name ?? '') } : null };
			if (record.program) out.app = record.program;
			return out;
		},

		async screen(id, opts = {}) {
			requireId(id);
			const [modes, text] = await Promise.all([blockCall(id, 'modes'), readScreenText(id)]);
			let lines = text === '' ? [] : text.split('\n');
			const tail = opts.tailLines;
			if (Number.isInteger(tail) && tail >= 0 && lines.length > tail) lines = tail === 0 ? [] : lines.slice(-tail);
			return { text: lines.join('\n'), alternate: modes?.screen === 'alternate', lines: lines.length };
		},

		async type(id, text) {
			if (typeof text !== 'string') throw new CarrierError('refused', 'type: text must be a string');
			if (text === '') return;
			await write(id, text);
		},

		async keys(id, names) {
			requireId(id);
			if (!Array.isArray(names) || names.some((n) => typeof n !== 'string' || !KEY_NAME.test(n))) throw new CarrierError('refused', `keys: invalid key names ${JSON.stringify(names)}`);
			if (names.length === 0) return;
			await rex(['send-key', '-b', id, ...names]);
		},

		async runLine(id, commandLine, opts = {}) {
			if (typeof commandLine !== 'string' || /[\r\n]/.test(commandLine)) throw new CarrierError('refused', 'runLine: one line without newlines is required');
			const deadline = Date.now() + Math.max(0, opts.waitMs || 0);
			let proc = await carrier.process(id);
			// A new block's login shell runs its startup files first; waitMs lets the caller wait for its prompt.
			while (!proc.shellOwnsForeground && Date.now() < deadline) {
				await new Promise((r) => setTimeout(r, Math.min(SHELL_POLL_MS, Math.max(1, deadline - Date.now()))));
				proc = await carrier.process(id);
			}
			if (!proc.shellOwnsForeground) throw new CarrierError('busy', `runLine: ${proc.foreground?.name || 'a program'} owns the foreground, not the shell`, { foreground: proc.foreground?.name ?? null });
			await write(id, commandLine + '\r');
		},

		async create(opts = {}) {
			const common = [];
			if (opts.cwd) common.push('-c', opts.cwd);
			for (const [k, v] of Object.entries(opts.env || {})) {
				if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(k)) throw new CarrierError('refused', `create: invalid environment name ${JSON.stringify(k)}`);
				common.push('--env', `${k}=${v}`);
			}
			const command = Array.isArray(opts.command) && opts.command.length ? ['--', ...opts.command.map(String)] : [];
			if (opts.command !== undefined && !command.length) throw new CarrierError('refused', 'create: command must be a non-empty argv');
			const focus = `--focus=${opts.focus === true}`;
			let id;
			if (opts.beside) {
				const dir = DIRECTIONS[opts.direction || 'right'];
				if (!dir) throw new CarrierError('refused', `create: invalid direction ${JSON.stringify(opts.direction)}`);
				const ratio = [];
				if (opts.ratio !== undefined) {
					if (!(typeof opts.ratio === 'number' && opts.ratio > 0 && opts.ratio < 1)) throw new CarrierError('refused', `create: ratio must be between 0 and 1, got ${JSON.stringify(opts.ratio)}`);
					ratio.push(`--ratio=${Math.min(99, Math.max(1, Math.round(opts.ratio * 100)))}`);
				}
				const reply = await rexJson(['split', '-b', opts.beside, `--split=${dir}`, ...ratio, focus, ...(opts.label ? ['--label', opts.label] : []), ...common, '--json', ...command]);
				id = reply.block_ids?.[0];
			} else if (opts.group) {
				const reply = await rexJson(['window', 'new', '-s', opts.group, focus, ...common, '--json', ...(opts.label ? [opts.label] : []), ...command]);
				id = reply.block_ids?.[0] ?? reply.initial_windows?.[0]?.block_ids?.[0];
			} else {
				const reply = await rexJson(['new', ...(opts.label ? [opts.label] : []), ...common, '--json', ...command]);
				id = reply.initial_windows?.[0]?.block_ids?.[0];
			}
			if (!id) throw new CarrierError('unknown', 'create: rex named no new block');
			// `window new` and `new` name the window and the session, not the block. The block exists now, so its label is
			// best effort: a failure here must not turn a made target into a rejection (contract: create).
			if (!opts.beside && opts.label) await carrier.label(id, opts.label).catch(() => {});
			return id;
		},

		async label(id, text) {
			if (typeof text !== 'string') throw new CarrierError('refused', 'label: text must be a string');
			await rex(['block', 'rename', '--', requireId(id), text]);
		},

		async close(id) {
			try { await rex(['block', 'close', requireId(id)]); } catch (e) {
				if (e.code !== 'not_found') throw e;
			}
		},

		events(onEvent, onState) {
			let child = null, stopped = false, attempt = 0, timer = null, buffer = '';
			const state = (s) => { try { onState?.(s); } catch { /* the caller's handler must not end the stream */ } };
			const emit = (event) => { try { onEvent(event); } catch { /* same */ } };
			const connect = async () => {
				if (stopped) return;
				let server;
				try { server = await serverAddress(); } catch { return retry(); }
				if (stopped) return;
				if (!bin) return retry();
				let connected = false;
				buffer = '';
				child = spawn(bin, ['-S', server, '--autostart=false', `--timeout=${Math.max(1, Math.ceil(timeoutMs / 1000))}s`, 'events', '--all', '--json'], { env: baseEnv, stdio: ['ignore', 'pipe', 'pipe'] });
				const me = child;
				const up = () => {
					if (connected || stopped || child !== me) return;
					connected = true; attempt = 0;
					state('connected');
					emit({ type: 'resync' });
				};
				me.stdout.setEncoding('utf8');
				me.stdout.on('data', (chunk) => {
					buffer += chunk;
					let nl;
					while ((nl = buffer.indexOf('\n')) >= 0) {
						const line = buffer.slice(0, nl).trim();
						buffer = buffer.slice(nl + 1);
						if (!line) continue;
						up();
						let raw;
						try { raw = JSON.parse(line); } catch { continue; }
						for (const event of normalizeEvent(raw)) {
							emit(event);
							if (event.type === 'group_created') void announceInitialTargets(event.group, me);
						}
					}
				});
				me.stderr.resume();
				me.on('error', () => {});
				me.on('close', () => {
					if (probeTimer) clearTimeout(probeTimer);
					if (child === me) child = null;
					if (!stopped) retry();
				});
				// `rex events` prints nothing until something happens, so it has no "subscribed" signal. Every CLI
				// connection appears on the --all stream as client_joined, so a few bounded whoami probes make the
				// stream prove itself: 'connected' and 'resync' follow the first line it delivers.
				let probes = 0, probeTimer = null;
				const probe = () => {
					probeTimer = null;
					if (connected || stopped || child !== me || probes >= PROBE_MS.length) return;
					exec(['whoami', '--json'], { server }).catch(() => {});
					probeTimer = setTimeout(probe, PROBE_MS[probes++]);
					probeTimer.unref?.();
				};
				probeTimer = setTimeout(probe, 100);
				probeTimer.unref?.();
			};
			// Rex announces a new session without block_created events for the blocks it starts with; the carrier
			// reads the session once and announces them, so every target arrives as target_created.
			const announceInitialTargets = async (group, me) => {
				let view;
				try { view = await rexJson(['api', 'call', '-s', group, 'session.view', '{}']); } catch { return; }
				if (stopped || child !== me) return;
				for (const w of mapView({ session_id: group }, view).windows) for (const t of w.targets) emit({ type: 'target_created', target: t.id, group, window: w.id });
			};
			const retry = () => {
				if (stopped) return;
				state('reconnecting');
				const delay = BACKOFF_MS[Math.min(attempt++, BACKOFF_MS.length - 1)];
				timer = setTimeout(() => { timer = null; void connect(); }, delay);
				timer.unref?.();
			};
			void connect();
			return () => {
				if (stopped) return;
				stopped = true;
				if (timer) clearTimeout(timer);
				child?.kill('SIGTERM');
				child = null;
				state('closed');
			};
		},
	};
	return carrier;
}

/** Map one raw `rex events --all --json` object to carrier events (zero or more). */
function normalizeEvent(raw) {
	const type = raw?.type, payload = raw?.payload || {};
	if (type === 'session_created') return [{ type: 'group_created', group: payload.session?.session_id, ...(payload.session?.label ? { label: payload.session.label } : {}) }].filter((e) => e.group);
	if (type === 'session_destroyed' || type === 'session_removed' || type === 'session_closed') {
		const group = payload.session_id || payload.session?.session_id;
		return group ? [{ type: 'group_closed', group }] : [];
	}
	if (type !== 'session_event') return [];
	const group = payload.session_id, inner = payload.event || {}, p = inner.payload || {};
	switch (inner.type) {
		case 'block_created': return p.block_id ? [{ type: 'target_created', target: p.block_id, group, ...(p.window_id ? { window: p.window_id } : {}) }] : [];
		case 'block_closed': return p.block_id ? [{ type: 'target_closed', target: p.block_id, group }] : [];
		case 'window_created': case 'window_closed': case 'session_view_changed': case 'session_label_changed': case 'active_window_changed':
			return [{ type: 'layout', group }];
		case 'block_event': {
			const target = p.block_id, body = p.payload || {};
			if (!target) return [];
			// Only the root record (id "") is the target's status; nested records (id "a/b") are not surfaced.
			if (p.name === 'program_status_changed') return body.id ? [] : [{ type: 'program_status', target, status: mapStatusRecord(body.record) }];
			if (p.name === 'program_status_removed') return Array.isArray(body.ids) && !body.ids.includes('') ? [] : [{ type: 'program_status', target, status: null }];
			if (p.name === 'process_changed') return [{ type: 'process', target }];
			if (p.name === 'child_exited') return [{ type: 'exited', target, ...(Number.isInteger(body.exit_code) ? { exitCode: body.exit_code } : {}) }];
			return [];
		}
		default: return [];
	}
}

module.exports = { createRexCarrier, findRexBin, normalizeEvent, mapProcess, classify, isDefaultWindowLabel };
