// The AmPi property-test convention (fast-check). A property runs a stated number of generated cases from a fixed seed,
// so every gate run checks the same cases. A failure reports the seed, the replay path, the shrunk counterexample and
// the command that replays it. When the predicate threw, the report carries that error's message (`Got error: …`), and
// the thrown error keeps the original as its `cause`, with its stack. A counterexample is a finding: never weaken the property to make it pass.
// Replay: AMPI_PROPERTY_SEED=<seed> AMPI_PROPERTY_PATH=<path>, plus AMPI_PROPERTY_COMMANDS=<replayPath> when the
// counterexample is a fc.commands sequence (its arbitrary reads replayPath through commandsReplayPath). The printed
// Replay line carries every variable it needs, so it reproduces the shrunk counterexample in a fresh process. A wider
// local search: AMPI_PROPERTY_RUNS=<n> (with another AMPI_PROPERTY_SEED). Under CI these overrides are refused: the
// gate always runs the stated `numRuns` from SEED. test/property.test.ts checks both.
import fc from "fast-check";
import { relative } from "node:path";

/** The gate's seed. Changing it changes every property's cases; do that only on purpose. */
export const SEED = 20261215;
const OVERRIDES = ["AMPI_PROPERTY_SEED", "AMPI_PROPERTY_PATH", "AMPI_PROPERTY_RUNS", "AMPI_PROPERTY_COMMANDS"] as const;

/**
 * The run parameters for `numRuns` stated cases under `env`, and the `replayPath` a fc.commands arbitrary takes. This is
 * the only reader of the replay variables. Throws when CI is set and an override is too.
 */
export function runParameters(env: NodeJS.ProcessEnv, numRuns: number): { seed: number; path?: string; numRuns: number; replayPath?: string } {
	const set = OVERRIDES.filter((name) => env[name]);
	if (env.CI && set.length) throw new Error(`${set.join(", ")} set under CI=${env.CI}: a gate run checks the stated cases from SEED ${SEED}. Unset ${set.length > 1 ? "them" : "it"}; replay a failure locally.`);
	return { seed: Number(env.AMPI_PROPERTY_SEED || SEED), path: env.AMPI_PROPERTY_PATH || undefined, numRuns: Number(env.AMPI_PROPERTY_RUNS || numRuns), replayPath: env.AMPI_PROPERTY_COMMANDS || undefined };
}

/** The `replayPath` option for a fc.commands arbitrary (runParameters' replayPath): refused under CI like every override. */
export const commandsReplayPath = (env: NodeJS.ProcessEnv = process.env): string | undefined => runParameters(env, 0).replayPath;

/** The replay variables for a failure: seed and path, plus the fc.commands replayPath when the counterexample has one. */
export function replayVariables(details: { seed: number; counterexamplePath: string | null; counterexample: unknown }): string {
	const commands = /replayPath="([^"]*)"/.exec(fc.stringify(details.counterexample))?.[1];
	const quote = (value: string) => (/^[\w:./+=-]*$/.test(value) ? value : `'${value.replaceAll("'", "'\\''")}'`);
	return [`AMPI_PROPERTY_SEED=${details.seed}`, `AMPI_PROPERTY_PATH=${quote(details.counterexamplePath ?? "")}`, ...(commands === undefined ? [] : [`AMPI_PROPERTY_COMMANDS=${quote(commands)}`])].join(" ");
}

export async function checkProperty<Ts>(property: fc.IProperty<Ts> | fc.IAsyncProperty<Ts>, options: { numRuns: number; examples?: Ts[] }, env: NodeJS.ProcessEnv = process.env): Promise<void> {
	const { seed, path, numRuns } = runParameters(env, options.numRuns);
	const details = await fc.check(property as fc.IAsyncProperty<Ts>, { seed, path, numRuns, examples: options.examples ?? [], includeErrorInReport: true });
	if (!details.failed) return;
	const file = relative(process.cwd(), process.argv[1] ?? "<test file>");
	throw new Error(`${fc.defaultReportMessage(details)}\nReplay: ${replayVariables(details)} node scripts/run-tests.cjs ${file}`, { cause: details.errorInstance });
}
