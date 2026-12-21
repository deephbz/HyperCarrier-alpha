// Types of pixels.mjs (screenshot pixel diff). Authority: the .mjs beside this file.
import type { Page } from "playwright";

export type Box = { x: number; y: number; width: number; height: number };
export type PixelDiff = { changed: number; outside: number; total: number; width: number; height: number; png: Buffer };
/** Diffs two PNG screenshots in a Chromium canvas; `png` is the diff image. */
export function diffPngs(page: Page, before: Buffer, after: Buffer, boxes?: Box[]): Promise<PixelDiff>;
