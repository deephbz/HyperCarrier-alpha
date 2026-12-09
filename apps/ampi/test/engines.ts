// The browser engines a test run selects. AMPI_TEST_ENGINES names them, comma separated; unset selects every engine.
// A deselected engine's cases skip with the reason "engine not selected". A selected engine whose browser is missing
// still fails: the selection is a declared choice, not a fallback. Hosted Linux CI selects chromium; the macOS job
// selects webkit, the engine AmPi.app ships.
// A case that names no engine still opens one. Launching a deselected engine fails with the case's fix, so such a case
// cannot run silently in a job that did not select its engine (the macOS WebKit job ran 16 Chromium cases of
// thread-scroll-hold.test.ts on the runner's Chrome and passed its file bound).
import { chromium, webkit, type BrowserType } from "playwright";

export const ENGINE_NAMES = ["chromium", "webkit"] as const;
export type EngineName = (typeof ENGINE_NAMES)[number];

function selection(value: string | undefined): Set<EngineName> {
	if (value === undefined || value.trim() === "") return new Set(ENGINE_NAMES);
	const names = value.split(",").map((name) => name.trim()).filter(Boolean);
	const unknown = names.filter((name) => !(ENGINE_NAMES as readonly string[]).includes(name));
	if (unknown.length > 0) throw new Error(`AMPI_TEST_ENGINES names unknown engines: ${unknown.join(", ")}; known: ${ENGINE_NAMES.join(", ")}`);
	return new Set(names as EngineName[]);
}

const selected = selection(process.env.AMPI_TEST_ENGINES);

for (const [name, type] of [["chromium", chromium], ["webkit", webkit]] as const) if (!selected.has(name)) refuse(name, type);

/**
 * Makes every launch of a deselected engine throw the declaration its case lacks. It throws at the call, not in a
 * rejected promise: a fixture that caches its launch (`chrome ??= launch()`) keeps nothing, and its teardown
 * still closes the engines it did launch.
 */
function refuse(name: EngineName, type: BrowserType) {
	const launch = (): never => { throw new Error(`AMPI_TEST_ENGINES=${process.env.AMPI_TEST_ENGINES} does not select ${name}, and this case launched it. A case that opens ${name} declares { skip: engineSkip("${name}") } (test/engines.ts).`); };
	type.launch = launch;
	type.launchPersistentContext = launch;
	type.launchServer = launch;
}

/** The `skip` option for an engine's case: false when the run selects the engine. */
export function engineSkip(engine: string): string | false {
	return selected.has(engine as EngineName) ? false : "engine not selected";
}

/**
 * The options of a case that names no engine and opens Chromium, its fixture's default. A run that selects only WebKit
 * skips it; the Linux job runs it.
 */
export const chromiumCase = { skip: engineSkip("chromium") };
