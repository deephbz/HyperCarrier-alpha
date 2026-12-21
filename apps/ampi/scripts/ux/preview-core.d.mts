// Types of preview-core.mjs (UX preview argument, side and verdict logic). Authority: the .mjs beside this file.
import type { Box } from "./pixels.mjs";

export const USAGE: string;
export type PreviewArgs = { base: string; head: string; only: string[] | undefined; themes: string[]; variants: string[]; motion: string; out: string | undefined };
/** `--base` and `--head` are required; throws with USAGE on a bad argument. */
export function parseArgs(argv: readonly string[]): PreviewArgs;
export type Side = { spec: string; kind: "worktree" | "ref"; sha: string; base: string; untracked: string[]; submodules: string[]; note: string };
/** One side as a commit: a ref, or a worktree's HEAD or tracked-edit stash commit. */
export function resolveSide(repo: string, spec: string): Side;
/** The recipes named by `only`, in recipe order; every recipe when `only` is absent. */
export function selectScenes<T extends { id: string }>(recipes: readonly T[], only: readonly string[] | undefined): T[];
/** One shot per theme, or the scene's pinned theme. A variant names the head-side shot. */
export function shotsOf<S extends { id: string; theme?: string }>(scene: S, themes: readonly string[], variant?: string): { scene: S; theme: string; variant: string | undefined; key: string }[];
/** The union of the boxes plus padding, clamped to the viewport; the whole viewport without a box. */
export function cropBox(boxes: readonly Box[], viewport: { width: number; height: number }, pad?: number): Box;
/** The run's verdict: any failed side fails it, and so does any changed shot in an A/A run. */
export function verdict(run: {
	base: { sha: string };
	head: { sha: string };
	variants: readonly string[];
	shots: readonly { key: string; sides: { before: { error?: unknown; [field: string]: unknown }; after: { error?: unknown; [field: string]: unknown } }; diff: { changed: number } }[];
}): { ok: boolean; aa: boolean; failed: string[]; drift: string[] };
