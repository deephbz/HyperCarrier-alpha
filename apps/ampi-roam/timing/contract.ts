// How one answer arrived (README.md). trace-analytics reads these documents from the session's store: a change of a
// field's meaning needs a new version.
import { defineDocFamily } from "@earendil-works/pi-roam/v1/worker";
import { ampiPlugin } from "../plugin.ts";

/** Pi Roam shows an answer in steps of this many milliseconds (its default, which nothing here changes). */
export const RESOLUTION_MS = 100;
export const STALL_MS = 500;

export type Timing = {
	start: number;
	ttft?: number;
	firstKind?: "text" | "thinking" | "tool";
	stream?: number;
	stall?: number;
	stalls?: number;
	updates: number;
	resolution: number;
};
/** One per assistant entry; the key is its id. */
export const TimingDoc = defineDocFamily<Timing, Timing>({
	kind: ampiPlugin.id("answer-timing"), version: 1, scope: "conversation", history: "latest", fork: "initial", family: true,
	initial: (seen) => seen, checkpointWhen: () => true,
});
