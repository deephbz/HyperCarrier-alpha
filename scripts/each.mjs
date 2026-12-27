// Purpose: run one npm script in every plugin, and say at the end which failed.
// Usage: node scripts/each.mjs check|test
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

const script = process.argv[2];
const failed = [];
for (const folder of JSON.parse(readFileSync("package.json", "utf8")).workspaces) {
	if (!JSON.parse(readFileSync(`${folder}/package.json`, "utf8")).scripts?.[script]) continue;
	console.log(`\n== ${folder}: ${script}`);
	if (spawnSync("npm", ["run", "--silent", script], { cwd: folder, stdio: "inherit" }).status !== 0) failed.push(folder);
}
console.log(failed.length ? `\nfailed: ${failed.join(", ")}` : `\nevery plugin passed: ${script}`);
process.exitCode = failed.length ? 1 : 0;
