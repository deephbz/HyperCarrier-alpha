// Types of fixtures.mjs (browser fixture adapter). Authority: the .mjs beside this file.
import type { Page, WebSocketRoute } from "playwright";

/** The recipe fields the fixture reads; recipes.mjs scenes carry more. */
export type FixtureRecipe = { variant?: string; live?: boolean; pending?: boolean; reject?: boolean; [field: string]: unknown };
/** Every hub request the fixture answered, for the scene's audit. */
export type FixtureAudit = { requests: { op: string; host: string; disposition: string }[]; [field: string]: unknown };
/** The part of a WebSocketRoute the fixture uses; `through` may return a wrapper. */
export type FixtureSocket = Pick<WebSocketRoute, "connectToServer" | "onMessage" | "send">;

/** Pins the HUB_CLOCK values of one frame payload to a fixed page clock; unchanged without `clock`. */
export function pinHubClock<T>(kind: string, value: T, clock: number | undefined): T;
/** Routes the page's hub link through the browser fixture, the one way to install it. */
export function routeFixture(page: Page, recipe: FixtureRecipe, audit: FixtureAudit, options?: { clock?: number; through?: (ws: WebSocketRoute) => FixtureSocket }): Promise<void>;
