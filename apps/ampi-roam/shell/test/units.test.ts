// Purpose: AmPi's surfaces follow Pi Roam's text size (Cmd/Ctrl + and −, `plugins/chrome/text-size.tsx` upstream), which
// scales the root font size and so everything sized in rem. The rule: every AmPi stylesheet sizes text, spacing, row
// heights and touch targets in rem. px stays only for hairlines of 2px or less, in the conditions of @media, @container
// and @supports (a breakpoint must not move with the text size), and for iOS's 16px focus-zoom floor in a font-size's
// max(...). Scope: every stylesheet in the plugin's folder; sizes set in code are the components' own tests.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");

/** The plugin's stylesheets, from its folder: a checkout or the gate's copy, which has no Git. */
function stylesheets(folder = ""): string[] {
	return readdirSync(join(root, folder), { withFileTypes: true }).flatMap((entry) => {
		const path = join(folder, entry.name);
		if (entry.isDirectory()) return entry.name === "node_modules" || entry.name.startsWith(".") ? [] : stylesheets(path);
		return entry.isFile() && entry.name.endsWith(".css") ? [path] : [];
	});
}

/** Each px value of `css` the rule forbids, as `line: text`. */
export function offences(css: string): string[] {
	// Blank out comments and the three conditions, keeping line breaks so the reported lines stay right.
	const blank = (text: string) => text.replace(/[^\n]/g, " ");
	const code = css
		.replace(/\/\*[\s\S]*?\*\//g, blank)
		.replace(/@(media|container|supports)\b[^{]*/g, blank)
		.replace(/(font-size\s*:[^;{}]*max\([^;{}]*?)\b16px\b/g, (_, head: string) => `${head}    `);
	const found: string[] = [];
	code.split("\n").forEach((line, index) => {
		for (const match of line.matchAll(/(?<![\w.#-])-?(\d*\.?\d+)px\b/g))
			if (Number(match[1]) > 2) found.push(`${index + 1}: ${match[0]}`);
	});
	return found;
}

test("the rule itself: hairlines, conditions, comments and the iOS floor stay px; anything else is reported", () => {
	assert.deepEqual(
		offences(
			[
				"/* 56px lanes */ .a { border: 1px solid; outline-offset: 2px; margin: 0.5px }",
				"@media (width < 600px) { .b { padding: 3px 0.25rem } }",
				"@container panel (max-width: 420px) { .c { gap: 12px } }",
				".d { font-size: max(16px, 1em); height: max(16px, 1em) }",
				".e { inset: -4px; width: calc(100% - 2.5px) }",
			].join("\n"),
		),
		["2: 3px", "3: 12px", "4: 16px", "5: -4px", "5: 2.5px"],
	);
});

test("every AmPi stylesheet sizes in rem: px only for hairlines, conditions and the iOS floor", () => {
	const files = stylesheets();
	assert.ok(files.length >= 13, `found ${files.length} stylesheets`);
	const report = files.flatMap((file) => offences(readFileSync(join(root, file), "utf8")).map((line) => `${file}:${line}`));
	assert.deepEqual(report, [], `${report.length} px sizes would not follow Pi Roam's text size`);
});
