// Writes view/example.json, the example the page shows before there is a garden, from examples/tea-stall.jsx.
// Run it after a change there: `node examples/draw.ts`; the tests say when it was forgotten.
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { run } from "../core/run.ts";

export const exampleNow = async () => run(await readFile(join(import.meta.dirname, "tea-stall.jsx"), "utf8"));
if (import.meta.main) await writeFile(join(import.meta.dirname, "../view/example.json"), `${JSON.stringify(await exampleNow())}\n`);
