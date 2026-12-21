// Types of deploy-web.mjs (web bundle cache for deploys). Authority: the .mjs beside this file.
export { FIXED } from "./web-inputs.mjs";

/** The cache key of a checkout's web inputs; `memo` shares file hashes across one lookup. */
export function inputKey(checkout: string, inputs: readonly string[], memo?: Map<string, string>): string;
/** The newest cache entry whose recorded inputs still hash to its key in the checkout, or null. */
export function findCached(checkout: string, cacheDir: string): string | null;
/** Whether the hub on `port` serves the bundle of this checkout; `line` says what it serves. */
export function servedBundle(options: { port: number; checkout: string; cacheDir: string; headers?: Record<string, string> }): Promise<{ ok: boolean; line: string }>;
