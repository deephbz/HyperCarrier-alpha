// The template: its example is a real settings file, its links and names hold, and nothing of anybody's is in it.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { it } from "node:test";
import { checkValue } from "@earendil-works/pi-roam/v1";
import { problem } from "../clock.ts";
import { Settings } from "../config.ts";

const app = resolve(import.meta.dirname, "..");
const read = (...path: string[]) => readFileSync(join(app, ...path), "utf8");
const template = readdirSync(join(app, "template"));
const pages = [...template.map((name) => join("template", name)), "README.md", "START.md"];

it("the example clock is valid as it stands, without a mailbox", () => {
	const settings = JSON.parse(read("template", "hc.cos.example.jsonc").replace(/^\s*\/\/.*$/gm, ""));
	assert.equal(checkValue(Settings, settings), undefined);
	assert.equal(settings.mailbox, undefined);
	for (const wake of Object.values<never>(settings.clock)) assert.equal(problem(wake), undefined);
	const agents = read("template", "AGENTS.md");
	for (const { prompt } of Object.values<{ prompt: string }>(settings.clock))
		for (const [, heading] of prompt.matchAll(/"([^"]+)"/g)) assert.ok(agents.includes(`## ${heading}`), heading);
});

it("every link between the template's files holds, so that a copy of the folder is whole", () => {
	for (const name of template)
		for (const [, to] of read("template", name).matchAll(/\]\(([^)#:]+)\)/g)) assert.ok(template.includes(to!), `${name} → ${to}`);
});

it("holds nobody's ids, addresses or machine paths", () => {
	for (const page of pages) {
		const text = read(page);
		for (const personal of [/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}/i, /\/(?:Users|home)\/\w/, /[\w.+-]+@[\w-]+\.\w/, /https?:\/\/(?!mailbox\.example\.com|github\.com\/deephbz\/HyperCarrier-alpha\/)[^\s)"]+/])
			assert.doesNotMatch(text, personal, `${page}: ${personal}`);
	}
});
