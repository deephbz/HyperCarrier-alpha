// The source ratchet (scripts/lint-casts.cjs): each rule of its banned-API table goes red on a planted site, outright
// bans ignore the baseline, and every other count is held per file. Also the clip helper that the table names.
import "./bound.ts";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";
import { clipUnits } from "../src/shared/clip.ts";

type Site = { kind: string; at: string; what: string };
const lint = createRequire(import.meta.url)("../scripts/lint-casts.cjs") as {
	scan: (file: string, text: string) => Site[];
	check: (found: Site[], baseline: Record<string, Record<string, number>>) => { failures: string[]; lowerable: string[] };
	sources: () => string[];
	WIRE: Set<string>;
};
const kinds = (file: string, text: string) => lint.scan(file, text).map((site) => `${site.kind}@${site.at.slice(site.at.indexOf(":") + 1)}`);

test("crypto.randomUUID is banned outright in web/src, whatever the baseline, and not counted in the hub", () => {
	const planted = lint.scan("web/src/x.ts", "export const id = () => crypto.randomUUID();\nexport const other = globalThis.crypto.randomUUID;\n");
	assert.deepEqual(planted.map((site) => site.at), ["web/src/x.ts:1:25", "web/src/x.ts:2:22"]);
	const { failures } = lint.check(planted, { randomUUID: { "web/src/x.ts": 5 } });
	assert.equal(failures.length, 2);
	assert.match(failures[0]!, /^web\/src\/x\.ts:1:25 `crypto\.randomUUID` is banned here\. Instead: `newId\(\)` from web\/src\/ids\.ts/);
	assert.deepEqual(lint.scan("src/hub.ts", "export const id = () => crypto.randomUUID();"), []);
});

test("type escapes are banned outright in the wire files and held per file elsewhere", () => {
	const wire = [...lint.WIRE][0]!;
	const escapes = "export const a = (x: unknown) => x as never;\nexport const b = (x: string) => x as unknown as number;\nexport let c: any;\n";
	assert.deepEqual(kinds(wire, escapes), ["asNever@1:34", "asUnknownAs@2:33", "any@3:15"]);
	assert.equal(lint.check(lint.scan(wire, escapes), { any: { [wire]: 9 }, asNever: { [wire]: 9 }, asUnknownAs: { [wire]: 9 } }).failures.length, 3);
	const elsewhere = lint.scan("web/src/y.ts", escapes);
	assert.deepEqual(lint.check(elsewhere, { any: { "web/src/y.ts": 1 }, asNever: { "web/src/y.ts": 1 }, asUnknownAs: { "web/src/y.ts": 1 } }).failures, []);
	const moved = lint.check(elsewhere, { any: { "web/src/z.ts": 1 }, asNever: { "web/src/y.ts": 1 }, asUnknownAs: { "web/src/y.ts": 1 } });
	assert.equal(moved.failures.length, 1, "an `any` moved from z.ts to y.ts fails at y.ts");
	assert.match(moved.failures[0]!, /^any: rose above the per-file baseline in web\/src\/y\.ts 1\/0/);
	assert.deepEqual(moved.lowerable, ["any 1 -> 1"]);
});

test("a type escape counts through expression and type parentheses and non-null assertions", () => {
	const planted = [
		"declare const x: string;",
		"type User = { id: string };",
		"export const a = ((x as unknown)) as User;",
		"export const b = x as (never);",
		"export const c = (x as unknown)! as User;",
		"export const d = x as ((unknown)) as User;",
		"export const e = <User>(<unknown>x);",
		"export const f = ((x as unknown)!)! as (User);",
		"",
	].join("\n");
	assert.deepEqual(kinds("src/y.ts", planted), ["asUnknownAs@3:18", "asNever@4:18", "asUnknownAs@5:18", "asUnknownAs@6:18", "asUnknownAs@7:18", "asUnknownAs@8:18"]);
	assert.deepEqual(kinds("src/y.ts", "declare const x: string;\nexport const g = (x as string)! as unknown;\nexport const h = (x as (string)) as (number | never);\n"), [], "an escape needs `unknown` inside and `never` as the whole type");
});

test("an inline clip before an ellipsis counts, in a template or a concatenation; a plain slice does not", () => {
	const text = [
		"export const a = (s: string) => `${s.slice(0, 79)}…`;",
		"export const b = (s: string) => s.slice(0, 18) + \"…\";",
		"export const c = (s: string) => `${s.trim().substring(0, 9)}… more`;",
		"export const d = (s: string) => s.slice(0, 18);",
		"export const e = (s: string) => `${s.slice(1, 18)}…`;",
		"export const f = (s: string[]) => s.slice(0, 3).join(\", \") + \", …\";",
	].join("\n");
	assert.deepEqual(kinds("src/shared/x.ts", text), ["inlineClip@1:36", "inlineClip@2:33", "inlineClip@3:36"]);
});

test("a lint suppression comment is banned outright wherever it sits; prose and strings that mention one are not", () => {
	const text = [
		"// biome-ignore lint: loosely typed",
		"export type A = unknown;",
		"export function f(xs: number[]) {",
		"\tconst g = () => xs.length;",
		"\t/* eslint-disable no-console */",
		"\treturn g();",
		"\t// eslint-disable-next-line react-hooks/exhaustive-deps",
		"}",
		"// The deps are partial on purpose; no eslint-disable here.",
		"export const s = \"// prettier-ignore\";",
		"export const j = <div>{/* eslint-disable-line */}</div>;",
	].join("\n");
	const found = lint.scan("web/src/x.tsx", text);
	assert.deepEqual(found.map((site) => `${site.kind}@${site.at.slice(site.at.indexOf(":") + 1)}`), ["suppression@1:1", "suppression@5:2", "suppression@7:2", "suppression@11:24"]);
	assert.equal(lint.check(found, { suppression: { "web/src/x.tsx": 4 } }).failures.length, 4);
});

test("the scope is every source in src and web/src", () => {
	const files = lint.sources();
	for (const file of ["src/shared/protocol.ts", "src/pi/remote-agent.cjs", "web/src/ids.ts", "web/src/components/ThreadView.tsx", ...lint.WIRE]) assert.ok(files.includes(file), file);
	assert.ok(files.length > 150, `${files.length} files`);
	assert.ok(files.every((file) => /^(src|web\/src)\//.test(file)));
});

test("clipUnits clips to at most max units and never splits a surrogate pair", () => {
	assert.equal(clipUnits("short", 10), "short");
	assert.equal(clipUnits("abcdefghij", 5), "abcd…");
	const emoji = "ab😀cd";
	assert.equal(clipUnits(emoji, 4), "ab…", "the cut falls inside the pair, so the whole pair goes");
	assert.equal(clipUnits(emoji, 5), "ab😀…");
	for (let max = 1; max <= emoji.length; max++) {
		const out = clipUnits(emoji, max);
		assert.ok(out.length <= max, `${max}: ${out}`);
		assert.ok(!/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(out), `${max}: a lone high surrogate`);
	}
});
