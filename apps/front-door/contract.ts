// What the page learns from the server: the settings it needs and the days of what waits. Only the Pi's owners hold it.
import { arr, bool, nul, obj, Server, type Static, str, union } from "@earendil-works/pi-roam/v1";
import { homePlugin } from "./plugin.ts";

export const Front = obj({
	/** The session on top; `null` where the settings name none. */
	top: union([
		obj({
			session: str(),
			/** What to call it; `null` for the plugin's own words. */
			title: union([str(), nul()]),
			/** Whether the settings name a board. Without one, the page counts the questions in the session's garden. */
			board: bool(),
			/** For each open ask, the day (YYYY-MM-DD) it starts to count; `null` while the board can't be read. */
			asks: union([arr(str()), nul()]),
		}),
		nul(),
	]),
	/** The apps below it, in order; `null` for every app of the page. */
	apps: union([arr(obj({ app: str(), glyph: union([arr(str()), nul()]) })), nul()]),
});
export type Front = Static<typeof Front>;

export const FrontDoor = homePlugin.remote("front-door", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	state: { front: Front },
});
