// Loaded with --import into each test file's process by run-tests.cjs. On the file's first process start (any
// child_process call, or a Worker, whose spawns this preload cannot see), it writes the empty file that
// AMPI_TEST_SPAWN_MARK names. The runner scans for stray processes only after a file that wrote the mark: a file that
// started nothing cannot leave a process outside its group. syncBuiltinESMExports makes `import { spawn } from
// "node:child_process"` in the test's modules see the wrapped functions.
import childProcess from "node:child_process";
import { writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import workerThreads from "node:worker_threads";

const mark = process.env.AMPI_TEST_SPAWN_MARK;
if (mark) {
	let marked = false;
	const note = () => {
		if (marked) return;
		marked = true;
		writeFileSync(mark, "");
	};
	// spawn, exec, execFile and fork all start through ChildProcess.prototype.spawn.
	const proto = childProcess.ChildProcess.prototype, spawn = proto.spawn;
	proto.spawn = function (...args) { note(); return spawn.apply(this, args); };
	for (const name of ["spawnSync", "execSync", "execFileSync"]) {
		const original = childProcess[name];
		childProcess[name] = function (...args) { note(); return original.apply(this, args); };
	}
	const Worker = workerThreads.Worker;
	workerThreads.Worker = class extends Worker { constructor(...args) { note(); super(...args); } };
	syncBuiltinESMExports();
}
