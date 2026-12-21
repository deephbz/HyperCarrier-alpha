// Types of gallery.mjs (the preview gallery page). Authority: the .mjs beside this file.

/** run: { base, head, coverage: { ran, notRun }, verdict?, warnings, shots, createdAt? }; shots as preview.mjs records them. */
export function renderGallery(run: {
	base: { sha: string; [field: string]: unknown };
	head: { sha: string; [field: string]: unknown };
	coverage: { ran: unknown; notRun: unknown };
	verdict?: unknown;
	warnings: unknown[];
	shots: { key: string; diff: { changed: number; [field: string]: unknown }; [field: string]: unknown }[];
	createdAt?: string;
	[field: string]: unknown;
}): string;
