// The numbers of the automatic retry, its one switch, and what a reader may know of it.
import { bool, Server, method, obj } from "@earendil-works/pi-roam/v1";
import { ampiPlugin } from "../plugin.ts";

export const MINUTE = 60_000;
/**
 * Attempts of one episode: 2 + 5 + 16 × 15 minutes are a little over four hours awake. After that, something is
 * wrong that waiting does not repair.
 */
export const LIMIT = 18;
/** Attempts, whatever single steps worked in between, until a run ends with an answer or a person writes. */
export const TOTAL = 40;
/** Milliseconds awake before the next attempt, after `tries` of them. */
export const waitBefore = (tries: number) => ([2, 5][tries] ?? 15) * MINUTE;

/** One switch for all sessions of this Pi. */
export const RetrySwitch = ampiPlugin.remote("retry-switch", {
	version: 1, params: {}, hostAddress: () => Server(), admission: obj({}), state: { on: bool() },
});
/** Only the owner turns it. */
export const RetryControl = ampiPlugin.remote("retry-control", {
	version: 1, params: {}, hostAddress: () => Server(), admission: obj({}), methods: { turn: method(obj({ on: bool() })) },
});
