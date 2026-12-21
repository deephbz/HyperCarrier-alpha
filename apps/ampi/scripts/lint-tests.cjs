#!/usr/bin/env node
// A ratchet on the test-code patterns behind the flake classes of the last releases. It runs on two scopes, each with
// its own baseline: AmPi's tests (apps/ampi/test/*.ts, test/lint-baseline.json, every kind below) and the packages'
// tests (packages/<name>/{test,sim,composition,integration} and packages/<name>/*.test.*, packages/lint-baseline.json,
// the two wait kinds only; submodules keep their own gates). A member call counts by name as `a.b(…)` or `a["b"](…)`.
// It counts:
//   waitForTimeout   a `.waitForTimeout(…)` call: a fixed browser wait;
//   sleep            a `new Promise(…)` whose executor calls `setTimeout`, or a call of `setTimeout` from
//                    node:timers/promises, imported by name, as a namespace or as the default: a fixed wait in the
//                    test process (polling loops included). A timer is a
//                    deadline on an event-driven wait, not a sleep, only when its callback rejects the promise or
//                    builds an Error and never resolves it, and the executor resolves the promise outside every timer
//                    callback (an event path). A promise that only a timer settles is a fixed wait, even when its
//                    rejection is swallowed or it races an event. A call of a sleep helper (a function whose whole body
//                    is one fixed wait, such as `export const sleep = (ms) => new Promise(…)`) counts at the call too,
//                    whether the helper is local or imported from another scanned file, so a fixture cannot hide the
//                    waits of every test that imports it;
//   launch           a `.launch(…)`, `.launchPersistentContext(…)` or `.launchServer(…)` call in any test file outside
//                    the baseline's explicit `launchOwners` list: a browser that a case or helper opens itself
//                    instead of through a listed shared fixture, so engine selection and teardown have no single
//                    owner. A new owner is a reviewed baseline edit, never a file-name convention;
//   engineless       an async `test(…)`/`it(…)` case in a file that imports engines.ts whose options declare no engine
//                    (`{ skip: engineSkip(…) }` or `chromiumCase`): it would open a browser in any engine job.
// It reads the syntax tree, so comments and strings never match. A count may only go down, per file: each file's count
// of each kind is checked against its own count in test/lint-baseline.json (scripts/lint-ratchet.cjs), so a wait that
// moves to another file, or a new one paid for by a deletion elsewhere, fails at its new place. A lower count passes
// without a baseline edit. `--lower` rewrites the baseline to the current counts, and refuses when any file rose.
// `--record` rewrites it even when a file rose and names each raised file: use it only in a reviewed commit that
// changes what the ratchet counts.
// `npm run typecheck` runs it; `node scripts/lint-tests.cjs` runs it alone.
// Two lines of history pass this ratchet. main owns test/lint-baseline.json. The durable line (dev/ampi-int) has more
// tests, and only it has test/lint-baseline.durable.json: its counts over main's, per file, and its extra launch owners.
// When that file exists, the two add up per file, and `--lower` rewrites only that file, so the durable stack never edits main's
// file and a rebase never conflicts on it. The durable file is raised only by hand, in a reviewed durable commit.
require("./stdio-sync.cjs");
const { existsSync, readdirSync, readFileSync, writeFileSync } = require("node:fs");
const path = require("node:path");
const ratchet = require("./lint-ratchet.cjs");

const root = path.resolve(__dirname, "..");
const ts = require(require.resolve("typescript", { paths: [root] }));
const BASELINE = path.join(root, "test", "lint-baseline.json");
const DURABLE = path.join(root, "test", "lint-baseline.durable.json");
const KINDS = ["waitForTimeout", "sleep", "launch", "engineless"];
/** What to use instead, by kind. */
const INSTEAD = {
	waitForTimeout: "wait for a state the page publishes (a locator, `waitForFunction`, a ready attribute), not for time",
	sleep: "wait for the event or state itself (an awaited promise, `waitFor` on a condition the code publishes), not for time",
	launch: "open the page through a shared fixture listed in lint-baseline.json `launchOwners`, which owns the engine and its teardown",
	engineless: "declare the case's engine: `{ skip: engineSkip(engine) }` in a loop over ENGINE_NAMES, or `chromiumCase` (test/engines.ts)",
};
const LAUNCHES = new Set(["launch", "launchPersistentContext", "launchServer"]);

const TIMERS = new Set(["node:timers/promises", "timers/promises"]);
/** The sleep helpers of timers/promises, as a namespace or default import (`t.setTimeout`) sees them. */
const TIMER_SLEEPS = new Set(["setTimeout"]);
/** A member call's object and name: `a.b` or `a["b"]`, or undefined for a computed name. */
const member = (callee) => {
	if (ts.isPropertyAccessExpression(callee)) return { object: callee.expression, name: callee.name.text };
	if (ts.isElementAccessExpression(callee) && (ts.isStringLiteral(callee.argumentExpression) || ts.isNoSubstitutionTemplateLiteral(callee.argumentExpression))) return { object: callee.expression, name: callee.argumentExpression.text };
	return undefined;
};
const KIND_OF = { ".mjs": ts.ScriptKind.JS, ".js": ts.ScriptKind.JS, ".cjs": ts.ScriptKind.JS, ".jsx": ts.ScriptKind.JSX, ".tsx": ts.ScriptKind.TSX };
const parse = (file, text) => ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, KIND_OF[path.extname(file)] ?? ts.ScriptKind.TS);
const RESOLVE = ["", ".ts", ".mts", ".mjs", ".js", ".cjs", "/index.ts", "/index.mjs", "/index.js"];
/** The scanned file that a relative import from `file` names, or undefined. */
function resolveImport(file, spec, helpers) {
	if (!spec.startsWith(".")) return undefined;
	const base = path.posix.normalize(path.posix.join(path.posix.dirname(file), spec));
	return RESOLVE.map((ext) => base + ext).find((candidate) => helpers.has(candidate));
}

/** Every counted site in one source, as `{ kind, at }` with `at` = `file:line:col`. Options as for `scanSource`. */
function scan(file, text, options = {}) {
	return scanSource(parse(file, text), file, options).found;
}

/**
 * Every counted site in one parsed source, and the sleep helpers it exports. `launchOwners` lists the files that may
 * launch a browser; `helpers` maps each scanned file to the sleep helpers it exports, so a call of one imported from a
 * fixture counts as a sleep at the call.
 */
function scanSource(source, file, { launchOwners = [], helpers = new Map() } = {}) {
	const found = [];
	const at = (node, kind) => {
		const { line, character } = source.getLineAndCharacterOfPosition(node.getStart(source));
		found.push({ kind, at: `${file}:${line + 1}:${character + 1}` });
	};
	const testFile = file.endsWith(".test.ts");
	const launchOwner = launchOwners.includes(file);
	let engines = false;
	const timerSleeps = new Set();
	// Sleep helpers this file may call: imported ones by local name, namespace imports by namespace, and local ones.
	const imported = new Set(), namespaces = new Map(), local = new Set();
	for (const statement of source.statements) {
		if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue;
		const from = statement.moduleSpecifier.text;
		if (/(^|\/)engines(\.ts)?$/.test(from)) engines = true;
		const named = statement.importClause?.namedBindings;
		if (TIMERS.has(from)) {
			if (named && ts.isNamedImports(named))
				for (const element of named.elements) if ((element.propertyName ?? element.name).text === "setTimeout") timerSleeps.add(element.name.text);
			if (named && ts.isNamespaceImport(named)) namespaces.set(named.name.text, TIMER_SLEEPS);
			if (statement.importClause?.name) namespaces.set(statement.importClause.name.text, TIMER_SLEEPS);
		}
		const module = helpers.get(resolveImport(file, from, helpers));
		if (!module?.size || !named) continue;
		if (ts.isNamespaceImport(named)) namespaces.set(named.name.text, module);
		else for (const element of named.elements) if (module.has((element.propertyName ?? element.name).text)) imported.add(element.name.text);
	}
	const isSetTimeout = (n) => {
		if (!ts.isCallExpression(n)) return false;
		if (ts.isIdentifier(n.expression)) return n.expression.text === "setTimeout";
		const call = member(n.expression);
		return call?.name === "setTimeout" && ts.isIdentifier(call.object) && call.object.text === "globalThis";
	};
	/** The executor's resolve and its aliases (`const done = resolve`). */
	const resolveNames = (executor, resolve) => {
		const names = new Set(resolve ? [resolve] : []), aliases = new Set();
		const look = (n) => {
			if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer && ts.isIdentifier(n.initializer) && names.has(n.initializer.text)) { names.add(n.name.text); aliases.add(n); }
			ts.forEachChild(n, look);
		};
		look(executor.body);
		return { names, aliases };
	};
	/** Whether `node` mentions a resolve name; with `outside`, skipping timer callbacks and alias declarations. */
	const mentions = (node, names, aliases, outside) => {
		let hit = false;
		const look = (n) => {
			if (hit) return;
			if (outside && aliases.has(n)) return;
			if (ts.isIdentifier(n) && names.has(n.text)) { hit = true; return; }
			if (outside && isSetTimeout(n)) { n.arguments.slice(1).forEach(look); return; }
			ts.forEachChild(n, look);
		};
		look(node);
		return hit;
	};
	// A timer is a deadline on an event-driven wait, not a sleep, only when its callback rejects or builds an Error and
	// never resolves, and the executor resolves the promise outside every timer callback.
	const deadline = (callback, names, reject, resolvesOnEvent) => {
		if (!callback || !resolvesOnEvent) return false;
		if (reject && ts.isIdentifier(callback)) return callback.text === reject;
		if (!ts.isArrowFunction(callback) && !ts.isFunctionExpression(callback)) return false;
		let hit = false;
		const look = (n) => {
			if (ts.isNewExpression(n) && ts.isIdentifier(n.expression) && /Error$/.test(n.expression.text)) hit = true;
			else if (reject && ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === reject) hit = true;
			ts.forEachChild(n, look);
		};
		look(callback.body);
		return hit && !mentions(callback.body, names, new Set(), false);
	};
	const callsSetTimeout = (executor) => {
		const name = (i) => executor.parameters[i] && ts.isIdentifier(executor.parameters[i].name) ? executor.parameters[i].name.text : undefined;
		const resolve = name(0), reject = name(1);
		const { names, aliases } = resolveNames(executor, resolve);
		const resolvesOnEvent = mentions(executor.body, names, aliases, true);
		let hit = false;
		const look = (n) => { if (hit) return; if (isSetTimeout(n) && !deadline(n.arguments[0], names, reject, resolvesOnEvent)) hit = true; else ts.forEachChild(n, look); };
		look(executor.body);
		return hit;
	};
	const declaresEngine = (args) => args.some((arg) => {
		if (ts.isIdentifier(arg)) return arg.text === "chromiumCase";
		if (!ts.isObjectLiteralExpression(arg)) return false;
		return arg.properties.some((p) => (p.name && ts.isIdentifier(p.name) && p.name.text === "skip") || (ts.isSpreadAssignment(p) && ts.isIdentifier(p.expression) && p.expression.text === "chromiumCase") || (ts.isShorthandPropertyAssignment(p) && p.name.text === "skip"));
	});
	/** Whether a call runs a sleep helper: a timers/promises `setTimeout`, or a helper declared here or imported. */
	const callsHelper = (n) => {
		if (!ts.isCallExpression(n)) return false;
		if (ts.isIdentifier(n.expression)) return timerSleeps.has(n.expression.text) || imported.has(n.expression.text) || local.has(n.expression.text);
		const call = member(n.expression);
		return Boolean(call && ts.isIdentifier(call.object) && namespaces.get(call.object.text)?.has(call.name));
	};
	const unwrap = (n) => { while (n && (ts.isParenthesizedExpression(n) || ts.isAwaitExpression(n) || ts.isAsExpression(n) || ts.isNonNullExpression(n) || ts.isSatisfiesExpression?.(n))) n = n.expression; return n; };
	/** Whether an expression is one fixed wait: a timer-only promise, or a sleep helper call. */
	const isSleep = (n) => {
		n = unwrap(n);
		if (!n) return false;
		if (ts.isNewExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === "Promise") {
			const executor = n.arguments?.[0];
			return Boolean(executor && (ts.isArrowFunction(executor) || ts.isFunctionExpression(executor)) && callsSetTimeout(executor));
		}
		return callsHelper(n);
	};
	/**
	 * A sleep helper: a function whose whole body is one fixed wait (`(ms) => new Promise((r) => setTimeout(r, ms))`,
	 * `async function delay(ms) { await sleep(ms); }`), or an alias of one. A polling loop is not one: it counts once,
	 * where its timer is.
	 */
	const isHelper = (init) => {
		init = unwrap(init);
		if (!init) return false;
		if (ts.isIdentifier(init)) return timerSleeps.has(init.text) || imported.has(init.text) || local.has(init.text);
		if (!ts.isArrowFunction(init) && !ts.isFunctionExpression(init) && !ts.isFunctionDeclaration(init)) return false;
		if (!init.body) return false;
		if (!ts.isBlock(init.body)) return isSleep(init.body);
		const body = init.body.statements.filter((st) => !ts.isEmptyStatement(st));
		if (body.length !== 1) return false;
		const [only] = body;
		return (ts.isReturnStatement(only) || ts.isExpressionStatement(only)) && isSleep(only.expression);
	};
	// Local helpers, to a fixed point, since a helper may call another.
	for (let grew = true; grew;) {
		grew = false;
		const look = (n) => {
			const name = (ts.isFunctionDeclaration(n) && n.name?.text) || (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.name.text);
			if (name && !local.has(name) && isHelper(ts.isFunctionDeclaration(n) ? n : n.initializer)) { local.add(name); grew = true; }
			ts.forEachChild(n, look);
		};
		look(source);
	}
	/** The sleep helpers this file exports, by exported name. */
	const exported = new Set();
	const exports = (n) => Boolean(n.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword));
	for (const statement of source.statements) {
		if (ts.isFunctionDeclaration(statement) && exports(statement) && statement.name && local.has(statement.name.text)) exported.add(statement.name.text);
		else if (ts.isVariableStatement(statement) && exports(statement))
			for (const d of statement.declarationList.declarations) { if (ts.isIdentifier(d.name) && local.has(d.name.text)) exported.add(d.name.text); }
		else if (ts.isExportDeclaration(statement) && statement.exportClause && ts.isNamedExports(statement.exportClause)) {
			const from = statement.moduleSpecifier && ts.isStringLiteral(statement.moduleSpecifier) ? statement.moduleSpecifier.text : undefined;
			const module = from === undefined ? undefined : TIMERS.has(from) ? new Set(["setTimeout"]) : helpers.get(resolveImport(file, from, helpers));
			for (const element of statement.exportClause.elements) {
				const name = (element.propertyName ?? element.name).text;
				if (from === undefined ? timerSleeps.has(name) || imported.has(name) || local.has(name) : module?.has(name)) exported.add(element.name.text);
			}
		}
	}
	/** A browser case awaits its browser; a synchronous case cannot open one. */
	const isAsync = (fn) => fn !== undefined && (ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) && Boolean(fn.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword));
	const visit = (node) => {
		if (ts.isCallExpression(node)) {
			const callee = node.expression;
			const call = member(callee);
			if (call) {
				if (call.name === "waitForTimeout") at(node, "waitForTimeout");
				else if (!launchOwner && LAUNCHES.has(call.name)) at(node, "launch");
				else if (callsHelper(node)) at(node, "sleep");
			} else if (ts.isIdentifier(callee)) {
				if (callsHelper(node)) at(node, "sleep");
				else if (engines && testFile && (callee.text === "test" || callee.text === "it") && isAsync(node.arguments.at(-1)) && !declaresEngine(node.arguments.slice(1, -1))) at(node, "engineless");
			}
		}
		if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "Promise") {
			const executor = node.arguments?.[0];
			if (executor && (ts.isArrowFunction(executor) || ts.isFunctionExpression(executor)) && callsSetTimeout(executor)) at(node, "sleep");
		}
		ts.forEachChild(node, visit);
	};
	visit(source);
	return { found, exported };
}

/**
 * Every counted site in `entries` (`{ file, text }`). It first finds the sleep helpers each file exports, to a fixed
 * point over re-exports, so a call of a helper imported from another scanned file counts where it is called.
 */
function scanAll(entries, launchOwners = []) {
	const sources = entries.map(({ file, text }) => ({ file, source: parse(file, text) }));
	const helpers = new Map(sources.map(({ file }) => [file, new Set()]));
	for (let grew = true; grew;) {
		grew = false;
		for (const { file, source } of sources) {
			const { exported } = scanSource(source, file, { helpers });
			if (exported.size > helpers.get(file).size) { helpers.set(file, exported); grew = true; }
		}
	}
	return sources.flatMap(({ file, source }) => scanSource(source, file, { launchOwners, helpers }).found);
}

/** The per-file ratchet (scripts/lint-ratchet.cjs) over this script's kinds. */
const tally = (found, kinds = KINDS) => ratchet.tally(found, kinds);
const check = (found, baseline, kinds = KINDS) => ratchet.check(found.filter((site) => kinds.includes(site.kind)), baseline, kinds, INSTEAD);
const { total } = ratchet;

/** main's baseline plus the durable line's extra counts: launch owners join, per-file counts add. */
function combine(main, extra) {
	if (!extra) return main;
	const sum = { launchOwners: [...new Set([...(main.launchOwners ?? []), ...(extra.launchOwners ?? [])])] };
	for (const kind of KINDS) {
		sum[kind] = { ...main[kind] };
		for (const [file, n] of Object.entries(extra[kind] ?? {})) sum[kind][file] = (sum[kind][file] ?? 0) + n;
	}
	return sum;
}

/** The durable file that `counts` needs over `main`: per file, the counts above main's. `rose` names each kind and file that grew. */
function durableLowered(counts, main, extra) {
	const next = { launchOwners: extra.launchOwners ?? [] }, rose = [];
	for (const kind of KINDS) {
		next[kind] = Object.fromEntries(Object.entries(counts[kind]).map(([file, n]) => [file, n - (main[kind]?.[file] ?? 0)]).filter(([, n]) => n > 0).sort(([a], [b]) => a.localeCompare(b)));
		const files = ratchet.rose({ [kind]: next[kind] }, extra, kind);
		if (files.length) rose.push(`${kind} in ${files.join(", ")}`);
	}
	return { next, rose };
}

/** AmPi's test sources, relative to apps/ampi. */
const ampiSources = () => readdirSync(path.join(root, "test")).filter((f) => f.endsWith(".ts")).sort().map((f) => `test/${f}`);

const SOURCE = /\.(ts|mts|cts|tsx|mjs|cjs|js)$/;
const TEST_DIRS = new Set(["test", "sim", "composition", "integration"]);
/**
 * The packages' test sources, relative to `repo`: every source under `packages/<name>/{test,sim,composition,integration}`
 * and every `packages/<name>/*.test.*`. A submodule (.gitmodules) has its own repository and gate, and stays out.
 */
function packageSources(repo) {
	const dir = path.join(repo, "packages");
	if (!existsSync(dir)) return [];
	const modules = existsSync(path.join(repo, ".gitmodules")) ? new Set([...readFileSync(path.join(repo, ".gitmodules"), "utf8").matchAll(/^\s*path\s*=\s*(\S+)/gm)].map((m) => m[1])) : new Set();
	const files = [];
	const walk = (rel) => {
		for (const entry of readdirSync(path.join(repo, rel), { withFileTypes: true })) {
			if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
			const child = `${rel}/${entry.name}`;
			if (entry.isDirectory()) walk(child);
			else if (SOURCE.test(entry.name) && !entry.name.endsWith(".d.ts")) files.push(child);
		}
	};
	for (const pkg of readdirSync(dir, { withFileTypes: true })) {
		const rel = `packages/${pkg.name}`;
		if (!pkg.isDirectory() || modules.has(rel)) continue;
		for (const entry of readdirSync(path.join(repo, rel), { withFileTypes: true })) {
			if (entry.isDirectory() && TEST_DIRS.has(entry.name)) walk(`${rel}/${entry.name}`);
			else if (entry.isFile() && SOURCE.test(entry.name) && /\.test\.[^.]+$/.test(entry.name)) files.push(`${rel}/${entry.name}`);
		}
	}
	return files.sort();
}

const repo = path.resolve(root, "../..");
/**
 * The scopes the ratchet runs: `base` is the directory file keys are relative to, `baseline` its file, `durable` the
 * durable line's extra file, when the scope has one, and `kinds` the kinds it counts. The packages count only waits:
 * `launch` and `engineless` are AmPi's browser-fixture rules, and a package's `.launch(…)` is not a browser.
 */
const scopes = () => [
	{ name: "apps/ampi/test", base: root, files: ampiSources(), baseline: BASELINE, durable: DURABLE },
	{ name: "packages", base: repo, files: packageSources(repo), baseline: path.join(repo, "packages", "lint-baseline.json"), kinds: ["waitForTimeout", "sleep"] },
];
const read = (file) => (existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : undefined);

/**
 * Runs one scope. `mode` is "check", "lower" (rewrite the baseline to the current counts; refuses when a file rose) or
 * "record" (rewrite it even when a file rose: only for a reviewed commit that changes what the ratchet counts, whose
 * diff shows each raised file). Returns `{ ok, out, err }` lines.
 */
function runScope(scope, mode = "check") {
	const start = process.hrtime.bigint();
	const label = `[lint-tests] ${scope.name}:`;
	const kinds = scope.kinds ?? KINDS;
	const out = [], err = [];
	const main = read(scope.baseline) ?? {};
	const extra = scope.durable ? read(scope.durable) : undefined;
	const baseline = combine(main, extra);
	const launchOwners = baseline.launchOwners ?? [];
	const found = scanAll(scope.files.map((file) => ({ file, text: readFileSync(path.join(scope.base, file), "utf8") })), launchOwners);
	const { counts, failures, lowerable } = check(found, baseline, kinds);
	const head = kinds.includes("launch") ? { launchOwners } : {};
	const write = (file, value) => writeFileSync(file, JSON.stringify(value, null, "\t") + "\n");
	if (mode === "record") {
		if (extra) return { ok: false, out, err: [`${label} --record refuses while ${path.basename(scope.durable)} exists; edit that file by hand.`] };
		write(scope.baseline, ratchet.sorted(counts, kinds, head));
		const raised = kinds.flatMap((kind) => ratchet.rose(counts, main, kind).map((file) => `${kind} ${file} ${main[kind]?.[file] ?? 0} -> ${counts[kind][file]}`));
		out.push(`${label} baseline recorded${raised.length ? `, raised: ${raised.join(", ")}` : ""}`);
		return { ok: true, out, err };
	}
	if (mode === "lower") {
		if (failures.length) return { ok: false, out, err: [...failures.map((failure) => `${label} ${failure}`), `${label} --lower refuses: a file rose.`] };
		if (extra) {
			const { next, rose } = durableLowered(counts, main, extra);
			if (rose.length) return { ok: false, out, err: [`${label} --lower refuses: a durable count rose (${rose.join(", ")}).`] };
			write(scope.durable, next);
			out.push(`${label} durable baseline lowered: ${lowerable.join(", ") || "no change"}`);
			return { ok: true, out, err };
		}
		write(scope.baseline, ratchet.sorted(counts, kinds, head));
		out.push(`${label} baseline lowered: ${lowerable.join(", ") || "no change"}`);
		return { ok: true, out, err };
	}
	err.push(...failures.map((failure) => `${label} ${failure}`));
	const summary = kinds.map((kind) => `${kind} ${total(counts[kind])}/${total(baseline[kind])}`).join(", ") + (extra ? " with the durable baseline" : "");
	const lower = lowerable.length ? ` · lower the baseline with \`node scripts/lint-tests.cjs --lower\` (${lowerable.join(", ")})` : "";
	out.push(`${label} ${scope.files.length} files, ${summary} (now/baseline)${lower}, ${(Number(process.hrtime.bigint() - start) / 1e9).toFixed(1)}s`);
	return { ok: failures.length === 0, out, err };
}

module.exports = { scan, scanAll, check, tally, combine, durableLowered, packageSources, runScope, KINDS };

if (require.main === module) {
	const mode = process.argv.includes("--record") ? "record" : process.argv.includes("--lower") ? "lower" : "check";
	let ok = true;
	for (const scope of scopes()) {
		if (!scope.files.length && !existsSync(scope.baseline)) continue;
		const result = runScope(scope, mode);
		for (const line of result.err) console.error(line);
		for (const line of result.out) console.log(line);
		ok &&= result.ok;
	}
	process.exit(ok ? 0 : 1);
}
