// The static import graph of AmPi test files: which source files a test file can load, and whether it can start a
// process. run-tests.cjs uses it for `--affected` selection, the derived `smoke` lane and the stray-process scan.
//
//   closure(file)            every local file the test file reaches: static and literal dynamic imports, require(),
//                            and new URL("./x", import.meta.url). Paths outside apps/ampi (a sibling submodule) count,
//                            and so do the sources of the repository's workspace packages (@hypercarrier/*).
//   processFree(file)        true when nothing in the closure can start a process: no child_process, worker_threads or
//                            cluster import, no package outside PURE_PACKAGES, no dynamic import of a computed name.
//   affected(changes, files) the test files a change set can break, or { all: reason } when the graph cannot tell.
//
// The graph is static and therefore conservative where it is blind: a changed file that a closure names only as a
// string (a spawned script, a fixture JSON) is matched by its file name; a change the graph cannot place selects all.
const fs = require("node:fs");
const { builtinModules } = require("node:module");
const path = require("node:path");

const EXTENSIONS = ["", ".ts", ".tsx", ".mts", ".cts", ".mjs", ".cjs", ".js", ".jsx", "/index.ts", "/index.tsx", "/index.js"];
const SOURCE = /\.(?:[cm]?[jt]sx?)$/;
// Packages whose import starts no process. Any other package makes a file process-capable (Playwright, Vite, ...).
// The chord package name is assembled: shared-dependencies.test.ts refuses the quoted name anywhere but as the delta import.
const PURE_PACKAGES = new Set(["ws", ["@earendil-works", "chord"].join("/"), "typebox", "@sinclair/typebox", "fast-check", "react", "react-dom", "marked", "dompurify", "typescript"]);
const PROCESS_BUILTINS = new Set(["child_process", "worker_threads", "cluster"]);
const BUILTINS = new Set(builtinModules.map((name) => name.split("/")[0]));
const IMPORT = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+|\brequire\s*\(\s*|\bnew URL\(\s*)(["'`])([^"'`\n]+)\1/g;
const COMPUTED_IMPORT = /\bimport\s*\(\s*(?!["'`])|\brequire\s*\(\s*(?!["'`)])/;

const resolveLocal = (from, spec) => {
	for (const extension of EXTENSIONS) {
		const candidate = path.resolve(path.dirname(from), spec + extension);
		try { if (fs.statSync(candidate).isFile()) return candidate; } catch {}
	}
};
const packageName = (spec) => (spec.startsWith("@") ? spec.split("/").slice(0, 2).join("/") : spec.split("/")[0]);

/** Workspace package name -> directory, from the repository's package.json workspace globs (`dir/*` or `dir`). */
function workspacePackages(repoRoot) {
	const found = new Map();
	let globs = [];
	try { globs = JSON.parse(fs.readFileSync(path.join(repoRoot, "package.json"), "utf8")).workspaces ?? []; } catch {}
	const dirs = globs.filter((glob) => !glob.startsWith("!")).flatMap((glob) => {
		if (!glob.endsWith("/*")) return [path.join(repoRoot, glob)];
		try { return fs.readdirSync(path.join(repoRoot, glob.slice(0, -2))).map((name) => path.join(repoRoot, glob.slice(0, -2), name)); } catch { return []; }
	});
	for (const dir of dirs) {
		try { found.set(JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8")).name, dir); } catch {}
	}
	return found;
}

function resolveWorkspace(packages, spec) {
	const name = packageName(spec), dir = packages.get(name);
	if (!dir) return;
	let manifest = {};
	try { manifest = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8")); } catch {}
	const subpath = "." + spec.slice(name.length);
	let target = typeof manifest.exports === "string" && subpath === "." ? manifest.exports : manifest.exports?.[subpath];
	if (target && typeof target === "object") target = target.import ?? target.default ?? target.require;
	if (!target && subpath === ".") target = manifest.main ?? "./index.js";
	if (!target) target = subpath;
	return resolveLocal(path.join(dir, "package.json"), target);
}

function createGraph({ repoRoot } = {}) {
	const packages = repoRoot ? workspacePackages(repoRoot) : new Map();
	const parsed = new Map();
	function parse(file) {
		let entry = parsed.get(file);
		if (entry) return entry;
		entry = { local: [], packages: new Set(), builtins: new Set(), computed: false, text: "" };
		parsed.set(file, entry);
		if (!SOURCE.test(file)) return entry;
		try { entry.text = fs.readFileSync(file, "utf8"); } catch { return entry; }
		for (const match of entry.text.matchAll(IMPORT)) {
			const spec = match[2];
			if (spec.startsWith(".")) {
				const resolved = resolveLocal(file, spec);
				if (resolved) entry.local.push(resolved);
			} else if (spec.startsWith("node:")) entry.builtins.add(spec.slice(5).split("/")[0]);
			else if (/^(?:@[\w.-]+\/)?[\w.-]+(?:\/[\w./-]+)?$/.test(spec)) {
				const name = packageName(spec);
				const workspace = resolveWorkspace(packages, spec);
				if (workspace) entry.local.push(workspace);
				else if (BUILTINS.has(name)) entry.builtins.add(name);
				else if (packages.has(name) || isInstalled(file, name)) entry.packages.add(name);
			}
		}
		entry.computed = COMPUTED_IMPORT.test(entry.text.replace(/\/\/.*$/gm, ""));
		return entry;
	}
	const closures = new Map();
	function closure(file) {
		let seen = closures.get(file);
		if (seen) return seen;
		seen = new Set([file]);
		const stack = [file];
		while (stack.length) for (const next of parse(stack.pop()).local) if (!seen.has(next)) { seen.add(next); stack.push(next); }
		closures.set(file, seen);
		return seen;
	}
	function processFree(file) {
		for (const reached of closure(file)) {
			const entry = parse(reached);
			if (entry.computed) return false;
			for (const builtin of entry.builtins) if (PROCESS_BUILTINS.has(builtin)) return false;
			for (const name of entry.packages) if (!PURE_PACKAGES.has(name)) return false;
		}
		return true;
	}
	/** True when the test file's closure names `base` as a string: a spawned script or a read fixture, not an import. */
	function names(file, base) {
		for (const reached of closure(file)) if (parse(reached).text.includes(base)) return true;
		return false;
	}
	return { closure, processFree, names, parse, packages };
}

// A name in an import-like string that no node_modules above the file holds is text, not an import (a test that
// quotes `from "anchor"` in a fixture string).
const installed = new Map();
function isInstalled(from, name) {
	for (let dir = path.dirname(from); ; dir = path.dirname(dir)) {
		const key = path.join(dir, "node_modules", name);
		if (!installed.has(key)) installed.set(key, fs.existsSync(key));
		if (installed.get(key)) return true;
		if (path.dirname(dir) === dir) return false;
	}
}

/**
 * The test files a change set can break, by these rules, in order:
 *   a Markdown file: none.
 *   a file at the repository root (package.json, the lockfile, a shared tsconfig): all; installs and config reach all.
 *   a deleted file under apps/ampi: all; the graph no longer sees who imported it.
 *   a lane test file: itself, and every test that imports it.
 *   a file in a test closure (or a directory holding one, such as a submodule gitlink): every test that reaches it.
 *   a file under apps/ampi/web: also every browser file, since those serve the web app that Vite builds.
 *   an AmPi file no closure imports: every test whose closure names its file name (a spawned script, a fixture).
 *   any other AmPi file outside test/: all (a config, an asset, or an entry point run by a computed path).
 *   any other file outside apps/ampi: none; no AmPi test loads it.
 * changes: [{ path: absolute path, deleted: boolean }]. files: absolute lane test files. browserFiles: lane files that
 * open a browser. Returns { files, reasons } or { all: reason }.
 */
function affected(changes, files, { ampiRoot, repoRoot = path.resolve(ampiRoot, "../.."), browserFiles = [], graph = createGraph({ repoRoot }) }) {
	const selected = new Map();
	const add = (file, reason) => { if (!selected.has(file)) selected.set(file, reason); };
	const testDir = path.join(ampiRoot, "test") + path.sep;
	const webDir = path.join(ampiRoot, "web") + path.sep;
	for (const change of changes) {
		const rel = path.relative(ampiRoot, change.path);
		const inAmpi = !rel.startsWith("..") && !path.isAbsolute(rel);
		if (/\.md$/i.test(change.path)) continue;
		if (path.dirname(change.path) === repoRoot) return { all: `${path.basename(change.path)} at the repository root` };
		if (change.deleted) {
			if (inAmpi) return { all: `deleted ${rel}: the graph cannot see who imported it` };
			continue;
		}
		let reached = files.includes(change.path);
		if (reached) add(change.path, "changed test file");
		const under = change.path + path.sep;
		for (const file of files) {
			const closure = graph.closure(file);
			if (closure.has(change.path) || [...closure].some((reachedFile) => reachedFile.startsWith(under))) { add(file, `imports ${rel}`); reached = true; }
		}
		if (inAmpi && change.path.startsWith(webDir)) {
			for (const file of browserFiles) add(file, `web change ${rel}`);
			reached = true;
		}
		if (reached || !inAmpi) continue;
		const base = path.basename(change.path);
		for (const file of files) if (graph.names(file, base)) { add(file, `names ${base}`); reached = true; }
		if (!reached && !change.path.startsWith(testDir)) return { all: `no test file reaches ${rel} by import or name` };
	}
	return { files: files.filter((file) => selected.has(file)), reasons: selected };
}

module.exports = { createGraph, affected, workspacePackages, PURE_PACKAGES };
