// Types of setup.mjs (scene setup steps). Authority: the .mjs beside this file.
import type { Page } from "playwright";
import type { Recipe } from "./recipes.mjs";

export type SetupContext = { demo?: unknown; [field: string]: unknown };
export type SetupStep = (page: Page, recipe: Recipe, ctx: SetupContext) => Promise<unknown>;
/** The setup steps a recipe may name. A recipe that names no step here fails its scene. */
export const STEPS: Record<string, SetupStep>;
/** Brings a loaded page to the recipe's state: open focus, then the `read` place, then the `setup` step. */
export function setup(page: Page, recipe: Recipe, ctx?: SetupContext): Promise<void>;
