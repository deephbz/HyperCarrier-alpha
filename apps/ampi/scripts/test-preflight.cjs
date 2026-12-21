#!/usr/bin/env node
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const repo = path.resolve(root, "../..");
function git(args) {
	const result = spawnSync("git", args, { cwd: repo, encoding: "utf8" });
	if (result.status !== 0) throw new Error((result.stderr || result.error?.message || "git failed").trim());
	return result.stdout.trimEnd();
}

(async () => {
try {
	// The submodules AmPi loads: derived from the package graph and relative imports (scripts/submodules.mjs).
	const { scope: dependencies } = (await import("./submodules.mjs")).ampiSubmodules(repo);
	// The guarded fix: plain `git -C <submodule>` on an uninitialized directory acts on this checkout.
	const fix = (submodule) => `node apps/ampi/scripts/submodules.mjs pin ${submodule}`;
	const status = git(["submodule", "status", "--", ...dependencies]);
	let failed = false;
	for (const line of status.split("\n").filter(Boolean)) {
		const match = line.match(/^([ +-U])([0-9a-f]+)\s+(\S+)/);
		if (!match) throw new Error(`cannot parse git submodule status: ${line}`);
		const [, state, actual, submodule] = match;
		if (!dependencies.includes(submodule)) continue;
		const pinned = git(["ls-tree", "HEAD", submodule]).match(/^160000 commit ([0-9a-f]+)\s/)?.[1];
		if (!pinned) throw new Error(`HEAD has no ${submodule} gitlink`);
		if (state === "-") {
			console.error(`AmPi tests need ${submodule} at ${pinned}; fix: ${fix(submodule)}`);
			failed = true;
		} else if (state === "+" || state === "U" || actual !== pinned) {
			console.error(`AmPi tests need ${submodule} at ${pinned} (found ${actual}); fix: ${fix(submodule)}`);
			failed = true;
		}
	}
	if (failed) {
		process.exitCode = 1;
		return;
	}
	// In a deploy checkout (a repository that holds the live worktree .worktrees/ampi-live, which deploy-live.sh moves),
	// HEAD must be deployable: every gitlink on its origin, and no unintended gitlink change against main
	// (scripts/pin-guard.mjs). Public and CI clones have no live worktree and skip it.
	const guard = path.join(__dirname, "pin-guard.mjs");
	const common = spawnSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd: repo, encoding: "utf8" }).stdout.trim();
	if (fs.existsSync(guard) && common && fs.existsSync(path.join(path.dirname(common), ".worktrees", "ampi-live"))) {
		const result = spawnSync(process.execPath, [guard, "--root", repo, "HEAD"], { cwd: repo, stdio: "inherit" });
		if (result.status !== 0) {
			process.exitCode = 1;
			return;
		}
	}
} catch (error) {
	console.error(`AmPi test preflight failed: ${error.message}`);
	process.exitCode = 1;
}
})();
