import "./bound.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import fc from "fast-check";
import { checkProperty, commandsReplayPath, runParameters, SEED } from "./property.ts";

// The property-test convention itself (test/property.ts): a gate run is reproducible, and a failure says what failed and how to replay it.

test("a CI run refuses every property override and runs the stated cases from the fixed seed", () => {
	for (const name of ["AMPI_PROPERTY_SEED", "AMPI_PROPERTY_PATH", "AMPI_PROPERTY_RUNS", "AMPI_PROPERTY_COMMANDS"]) {
		assert.throws(() => runParameters({ CI: "true", [name]: "7" }, 200), new RegExp(`${name} set under CI`), `${name} under CI`);
		assert.throws(() => commandsReplayPath({ CI: "true", [name]: "7" }), new RegExp(`${name} set under CI`), `${name} under CI, for a commands arbitrary`);
	}
	assert.equal(commandsReplayPath({ CI: "true" }), undefined);
	assert.deepEqual(runParameters({ CI: "true" }, 200), { seed: SEED, path: undefined, numRuns: 200, replayPath: undefined });
	assert.deepEqual(runParameters({}, 200), { seed: SEED, path: undefined, numRuns: 200, replayPath: undefined }, "no override: the same cases outside CI");
});

test("outside CI the overrides replay a seed and path or widen the search", () => {
	assert.deepEqual(runParameters({ AMPI_PROPERTY_SEED: "7", AMPI_PROPERTY_PATH: "3:1", AMPI_PROPERTY_RUNS: "5000", AMPI_PROPERTY_COMMANDS: "GBM:F" }, 200), { seed: 7, path: "3:1", numRuns: 5000, replayPath: "GBM:F" });
	assert.equal(commandsReplayPath({ AMPI_PROPERTY_COMMANDS: "GBM:F" }), "GBM:F");
});

// A toy fc.commands model that fails at its third increment, whatever the decrements between. Its counterexample
// shrinks along the path (from SEED: 1:3:4:3), so the shrunk sequence exists only with its replayPath.
type Counter = { n: number; incs: number };
class Inc implements fc.Command<Counter, Counter> {
	check = () => true;
	run(model: Counter, real: Counter) {
		model.n++;
		real.n++;
		real.incs++;
		assert.ok(real.incs < 3, `counter incremented ${real.incs} times`);
	}
	toString = () => "inc";
}
class Dec implements fc.Command<Counter, Counter> {
	check = () => true;
	run(model: Counter, real: Counter) {
		model.n--;
		real.n--;
	}
	toString = () => "dec";
}
const counter = (env: NodeJS.ProcessEnv) =>
	fc.property(fc.commands([fc.constant(new Inc()), fc.constant(new Dec())], { maxCommands: 12, size: "max", replayPath: commandsReplayPath(env) }), (cmds) => {
		fc.modelRun(() => ({ model: { n: 0, incs: 0 }, real: { n: 0, incs: 0 } }), cmds);
	});

test("the printed Replay line of a commands counterexample carries its replayPath and reproduces the shrunk failure", async () => {
	const failure = await checkProperty(counter({}), { numRuns: 25 }, {}).then(() => assert.fail("the toy model must fail"), (error: Error) => error);
	const replay = /\nReplay: (.*) node scripts\/run-tests\.cjs /.exec(failure.message)?.[1];
	assert.match(String(replay), /^AMPI_PROPERTY_SEED=\d+ AMPI_PROPERTY_PATH=\d+(:\d+)+ AMPI_PROPERTY_COMMANDS=\S+$/, "seed, path and the commands replayPath");
	const env = Object.fromEntries(String(replay).split(" ").map((pair) => pair.split("=", 2) as [string, string]));
	const shrunk = /Counterexample: (.*)/.exec(failure.message)?.[1];
	await assert.rejects(checkProperty(counter(env), { numRuns: 25 }, env), (error: Error) => {
		assert.equal(/Counterexample: (.*)/.exec(error.message)?.[1], shrunk, "the replay reproduces the same shrunk counterexample");
		assert.match(error.message, /counter incremented 3 times/);
		return true;
	});
	const { AMPI_PROPERTY_COMMANDS: _, ...withoutCommands } = env;
	await assert.rejects(checkProperty(counter(withoutCommands), { numRuns: 25 }, withoutCommands), /Unable to replay/, "seed and path alone do not replay a shrunk commands counterexample");
});

test("a failing property reports its seed, the shrunk counterexample and the replay command", async () => {
	await assert.rejects(checkProperty(fc.property(fc.nat(), (n) => n < 5), { numRuns: 100 }, {}), (error: Error) => {
		assert.match(error.message, new RegExp(`seed: ${SEED}, path: "[0-9:]+"`));
		assert.match(error.message, /Counterexample: \[5\]/, "fast-check shrinks to the smallest failing value");
		assert.match(error.message, new RegExp(`Replay: AMPI_PROPERTY_SEED=${SEED} AMPI_PROPERTY_PATH=[0-9:]+ node scripts/run-tests.cjs `));
		return true;
	});
	await checkProperty(fc.property(fc.nat(), (n) => n >= 0), { numRuns: 100 }, {});
});

test("a failing property reports the error its predicate threw, and keeps it as the cause", async () => {
	await assert.rejects(checkProperty(fc.property(fc.nat(), (n) => assert.ok(n < 5, `replica diverged at ${n}`)), { numRuns: 100 }, {}), (error: Error) => {
		assert.match(error.message, /Counterexample: \[5\]/);
		assert.match(error.message, /\nGot .*replica diverged at 5/, "the predicate's own message is in the report");
		assert.match(String((error.cause as Error)?.message), /replica diverged at 5/, "the original error is the cause");
		return true;
	});
});
