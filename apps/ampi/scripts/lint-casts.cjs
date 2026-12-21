#!/usr/bin/env node
// A ratchet on the source patterns that hide a type or repeat a known hazard, over every source in apps/ampi/src and
// apps/ampi/web/src. Each row of RULES names a pattern, where it is banned outright, and what to write instead:
//   asNever, asUnknownAs, any   the escapes that hide a value's type (docs/wire-boundary.md, rule 3). Banned outright in
//                               the files that produce hub → browser values (WIRE); counted per file elsewhere;
//   randomUUID                  `crypto.randomUUID` in web/src: it exists only in a secure context, and a hub served
//                               over http from a LAN address is not one (49a1387e3). Banned outright;
//   inlineClip                  `s.slice(0, n)` followed by `…`: it splits a surrogate pair at the cut (51f1c33b0);
//   suppression                 an `eslint-disable`, `biome-ignore` or `prettier-ignore` comment: no such linter runs on
//                               this code, so the comment only teaches the next reader that one does. Banned outright.
// It reads the syntax tree, so strings never match, and comments match only for `suppression`. Outside its outright
// scope a count may only go down, per file (scripts/lint-ratchet.cjs), against scripts/lint-casts-baseline.json.
// `--lower` rewrites the baseline to the current counts and refuses when a file rose; `--record` rewrites it even then,
// for a reviewed commit that changes a rule. `npm run typecheck` runs it; `node scripts/lint-casts.cjs` runs it alone.
require("./stdio-sync.cjs");
const { existsSync, readdirSync, readFileSync, writeFileSync } = require("node:fs");
const path = require("node:path");
const ratchet = require("./lint-ratchet.cjs");

const root = path.resolve(__dirname, "..");
const ts = require(require.resolve("typescript", { paths: [root] }));
const BASELINE = path.join(__dirname, "lint-casts-baseline.json");
/** The files that produce hub → browser values: no type escape at all. */
const WIRE = new Set(["src/pi/host.ts", "src/pi/host-wire.ts", "src/pi/copy-index-file.ts", "src/pi/projection.ts", ...readdirSync(path.join(root, "src/pi/views")).filter((f) => f.endsWith(".ts")).map((f) => `src/pi/views/${f}`)]);
const web = (file) => file.startsWith("web/src/");
/**
 * The banned-API table: kind, the files it applies to (`scope`, default every file), the files where it is banned
 * outright, and what to use instead.
 */
const RULES = {
	asNever: { banned: (file) => WIRE.has(file), instead: "declare the type; on the wire, declare it in src/shared/protocol.ts" },
	asUnknownAs: { banned: (file) => WIRE.has(file), instead: "declare the type; on the wire, declare it in src/shared/protocol.ts" },
	any: { banned: (file) => WIRE.has(file), instead: "`unknown` and a narrowing check, or the declared type; on the wire, declare it in src/shared/protocol.ts" },
	randomUUID: { scope: web, banned: web, instead: "`newId()` from web/src/ids.ts, which works on an insecure origin" },
	inlineClip: { banned: () => false, instead: "`clipUnits(text, max)` from src/shared/clip.ts, which never splits a surrogate pair" },
	suppression: { banned: () => true, instead: "no linter reads it: state the reason in a plain comment, or fix the code" },
};
const KINDS = Object.keys(RULES);
const INSTEAD = Object.fromEntries(KINDS.map((kind) => [kind, RULES[kind].instead]));
const SUPPRESSION = /^\/[/*]\s*(eslint-disable|eslint-enable|biome-ignore|prettier-ignore)\b/;
const KIND_OF = { ".tsx": ts.ScriptKind.TSX, ".jsx": ts.ScriptKind.JSX, ".js": ts.ScriptKind.JS, ".mjs": ts.ScriptKind.JS, ".cjs": ts.ScriptKind.JS };

/** Every counted site in one source, as `{ kind, at, what }` with `at` = `file:line:col`. */
function scan(file, text) {
	const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, KIND_OF[path.extname(file)] ?? ts.ScriptKind.TS);
	const found = [];
	const at = (pos, kind, what) => {
		if (RULES[kind].scope && !RULES[kind].scope(file)) return;
		const { line, character } = source.getLineAndCharacterOfPosition(pos);
		found.push({ kind, at: `${file}:${line + 1}:${character + 1}`, what });
	};
	const unwrap = (n) => { while (ts.isParenthesizedExpression(n) || ts.isNonNullExpression(n)) n = n.expression; return n; };
	/** The type inside any parentheses: `(never)` is `never`. */
	const bare = (t) => { while (ts.isParenthesizedTypeNode(t)) t = t.type; return t; };
	const isAssertion = (n) => ts.isAsExpression(n) || ts.isTypeAssertionExpression(n);
	/** `x.slice(0, n)`, `x.substring(0, n)` or `x.substr(0, n)`. */
	const isCut = (n) => {
		n = unwrap(n);
		return ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && ["slice", "substring", "substr"].includes(n.expression.name.text) && n.arguments.length === 2 && ts.isNumericLiteral(n.arguments[0]) && n.arguments[0].text === "0" ? n : undefined;
	};
	const ellipsis = (n) => (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) && n.text.startsWith("…");
	const isCrypto = (n) => (ts.isIdentifier(n) && n.text === "crypto") || (ts.isPropertyAccessExpression(n) && n.name.text === "crypto");
	const comments = new Set();
	const comment = (range) => {
		if (comments.has(range.pos)) return;
		comments.add(range.pos);
		if (SUPPRESSION.test(text.slice(range.pos, range.end))) at(range.pos, "suppression", "a lint suppression comment");
	};
	// Every comment is the leading or trailing trivia of some token, so walk the tokens too (a comment before a
	// closing brace leads no node). JSX text is not trivia.
	const trivia = (node) => {
		if (ts.isJsxText(node)) return;
		for (const range of ts.getLeadingCommentRanges(text, node.pos) ?? []) comment(range);
		for (const range of ts.getTrailingCommentRanges(text, node.end) ?? []) comment(range);
		for (const child of node.getChildren(source)) trivia(child);
	};
	trivia(source);
	const visit = (node) => {
		// Parentheses and `!` change no type: `((x as unknown))! as T` is `x as unknown as T`, `x as (never)` is `as never`.
		if (isAssertion(node)) {
			if (bare(node.type).kind === ts.SyntaxKind.NeverKeyword) at(node.getStart(source), "asNever", "`as never`");
			const inner = unwrap(node.expression);
			if (isAssertion(inner) && bare(inner.type).kind === ts.SyntaxKind.UnknownKeyword) at(node.getStart(source), "asUnknownAs", "`as unknown as`");
		}
		if (node.kind === ts.SyntaxKind.AnyKeyword) at(node.getStart(source), "any", "`any`");
		if (ts.isPropertyAccessExpression(node) && node.name.text === "randomUUID" && isCrypto(node.expression)) at(node.getStart(source), "randomUUID", "`crypto.randomUUID`");
		if (ts.isTemplateExpression(node))
			for (const span of node.templateSpans) { const cut = isCut(span.expression); if (cut && span.literal.text.startsWith("…")) at(cut.getStart(source), "inlineClip", "an inline clip"); }
		if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken && ellipsis(unwrap(node.right))) {
			const cut = isCut(node.left);
			if (cut) at(cut.getStart(source), "inlineClip", "an inline clip");
		}
		ts.forEachChild(node, visit);
	};
	visit(source);
	return found;
}

/**
 * The check: a site in a kind's outright scope always fails; elsewhere the per-file ratchet applies. Outright sites
 * never enter the ratchet's counts, so a baseline can never allow one.
 */
function check(found, baseline) {
	const outright = found.filter((site) => RULES[site.kind].banned(site.at.slice(0, site.at.indexOf(":"))));
	const counted = found.filter((site) => !outright.includes(site));
	const result = ratchet.check(counted, baseline, KINDS, INSTEAD, "source");
	const banned = outright.map((site) => `${site.at} ${site.what} is banned here. Instead: ${RULES[site.kind].instead}.`);
	return { ...result, failures: [...banned, ...result.failures] };
}

const SOURCE = /\.(ts|tsx|mts|cts|js|mjs|cjs)$/;
/** The sources in scope, relative to apps/ampi. */
function sources() {
	const files = [];
	const walk = (rel) => {
		for (const entry of readdirSync(path.join(root, rel), { withFileTypes: true })) {
			const child = `${rel}/${entry.name}`;
			if (entry.isDirectory()) { if (entry.name !== "node_modules") walk(child); }
			else if (SOURCE.test(entry.name)) files.push(child);
		}
	};
	walk("src");
	walk("web/src");
	return files.sort();
}

module.exports = { scan, check, sources, KINDS, RULES, WIRE };

if (require.main === module) {
	const start = process.hrtime.bigint();
	const files = sources();
	const baseline = existsSync(BASELINE) ? JSON.parse(readFileSync(BASELINE, "utf8")) : {};
	const found = files.flatMap((file) => scan(file, readFileSync(path.join(root, file), "utf8")));
	const { counts, failures, lowerable } = check(found, baseline);
	const write = () => writeFileSync(BASELINE, JSON.stringify(ratchet.sorted(counts, KINDS), null, "\t") + "\n");
	if (process.argv.includes("--record")) {
		write();
		const raised = KINDS.flatMap((kind) => ratchet.rose(counts, baseline, kind).map((file) => `${kind} ${file} ${baseline[kind]?.[file] ?? 0} -> ${counts[kind][file]}`));
		console.log(`[lint-casts] baseline recorded${raised.length ? `, raised: ${raised.join(", ")}` : ""}`);
		process.exit(0);
	}
	for (const failure of failures) console.error(`[lint-casts] ${failure}`);
	if (process.argv.includes("--lower")) {
		if (failures.length) { console.error("[lint-casts] --lower refuses: a site is banned or a file rose."); process.exit(1); }
		write();
		console.log(`[lint-casts] baseline lowered: ${lowerable.join(", ") || "no change"}`);
		process.exit(0);
	}
	const summary = KINDS.map((kind) => `${kind} ${ratchet.total(counts[kind])}/${ratchet.total(baseline[kind])}`).join(", ");
	const lower = lowerable.length ? ` · lower the baseline with \`node scripts/lint-casts.cjs --lower\` (${lowerable.join(", ")})` : "";
	console.log(`[lint-casts] ${files.length} files, ${summary} (now/baseline)${lower}, ${(Number(process.hrtime.bigint() - start) / 1e9).toFixed(1)}s`);
	process.exit(failures.length ? 1 : 0);
}
