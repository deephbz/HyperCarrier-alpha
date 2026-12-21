// Types of web-inputs.mjs (web bundle input stamp). Authority: the .mjs beside this file.

/** The stamp file name in a web dist directory. */
export const STAMP: ".web-inputs.json";
/** Inputs every web build depends on, relative to the checkout. */
export const FIXED: string[];
/** sha256 of a file, or "missing"; `memo` shares hashes within one lookup. */
export function hashFile(file: string, memo: Map<string, string>): string;
/** The build's input files from Vite's module ids plus its tools, checkout-relative when inside the checkout. */
export function buildInputs(checkout: string, ids: Iterable<string>): string[];
export function writeStamp(checkout: string, outDir: string, inputs: readonly string[]): void;
/** Vite plugin for web/vite.config.ts: after a build writes its bundle, record its inputs in <outDir>/STAMP. */
export function webInputsPlugin(checkout: string): import("vite").Plugin;
/** Whether <checkout>/apps/ampi/web/dist was built from the current files; detail names the fix when it was not. */
export function webDistCurrent(checkout: string): { ok: boolean; detail: string };
