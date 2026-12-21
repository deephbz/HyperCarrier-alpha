import "./bound.ts";
import assert from "node:assert/strict";
import { mkdirSync, rmSync, statSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { test } from "node:test";
import { tempHome } from "./helpers.ts";

// `npm run typecheck` checks incrementally (scripts/typecheck.cjs): tsgo reuses the build-info file of the last check.
// A stale build-info must never hide an error or report a fixed one. Each step of an agent's loop, on a small
// two-file project, reports exactly the errors of its own tree; every step but the unchanged rerun differs from the
// step before, so a stale result fails (failure: a dependency's edit left the dependent's errors unreported, or a
// branch switch that kept file times served the old result).

type Run = { status: number; output: string };
const { buildInfo, check, errors } = createRequire(import.meta.url)("../scripts/typecheck.cjs") as {
	buildInfo(cwd: string, project: string): string;
	check(compiler: "tsgo", project: string, incremental: boolean, cwd: string): Promise<Run>;
	errors(output: string): Set<string>;
};

test("incremental typecheck: an edit, an unchanged rerun, a revert, a branch switch and a deleted file each report their own errors", async (t) => {
	const dir = tempHome();
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	mkdirSync(join(dir, "src"));
	writeFileSync(join(dir, "tsconfig.json"), JSON.stringify({ compilerOptions: { strict: true, noEmit: true, module: "nodenext", target: "es2023", allowImportingTsExtensions: true, types: [] }, include: ["src"] }));
	const a = join(dir, "src", "a.ts"), b = join(dir, "src", "b.ts");
	const write = (file: string, text: string) => writeFileSync(file, text);
	write(a, "export const value: number = 1;\n");
	write(b, 'import { value } from "./a.ts";\nexport const twice: number = value * 2;\n');

	const steps: [string, string[]][] = [];
	const step = async (name: string, expected: string[]) => {
		const incremental = await check("tsgo", "tsconfig.json", true, dir);
		const found = [...errors(incremental.output)].sort();
		assert.equal(incremental.status === 0, found.length === 0, `${name}: the exit status agrees with the errors`);
		assert.deepEqual(found.map((e) => e.replace(/^.*src[\\/]/, "")), expected, `${name}: errors`);
		steps.push([name, found]);
	};

	await step("first check", []);
	assert.ok(statSync(buildInfo(dir, "tsconfig.json")).size > 0, "the check wrote this checkout's build-info file");
	const other = tempHome();
	t.after(() => rmSync(other, { recursive: true, force: true }));
	assert.notEqual(buildInfo(other, "tsconfig.json").replace(other, ""), buildInfo(dir, "tsconfig.json").replace(dir, ""), "two checkouts never share a build-info file, even through one node_modules");
	// The dependency changes type; the unchanged dependent must be rechecked.
	write(a, 'export const value: string = "1";\n');
	await step("edit of a dependency", ["b.ts(2,30) TS2362"]);
	await step("unchanged rerun keeps the error", ["b.ts(2,30) TS2362"]);
	write(a, "export const value: number = 1;\n");
	await step("revert", []);
	// A branch switch can leave a file's time as it was; only its content tells. Same times, new content.
	const { atime, mtime } = statSync(b);
	write(b, 'import { value } from "./a.ts";\nexport const twice: number = value + "2";\n');
	utimesSync(b, atime, mtime);
	await step("branch switch with unchanged file times", ["b.ts(2,14) TS2322"]);
	write(b, 'import { value } from "./a.ts";\nexport const twice: number = value * 2;\n');
	utimesSync(b, atime, mtime);
	await step("switch back", []);
	unlinkSync(a);
	await step("deleted dependency", ["b.ts(1,23) TS2307"]);
	assert.equal(steps.length, 7);
});
