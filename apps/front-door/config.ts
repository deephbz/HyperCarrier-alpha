// `hc.home.json` beside the Pi's other config files. Read live: a saved edit applies without a reload. Every value of
// one person's (session, names, board and the board's words) is there, none in this source.
import { arr, int, obj, opt, type Static, str, union } from "@earendil-works/pi-roam/v1";
import { defineConfigFile } from "@earendil-works/pi-roam/v1/server";
import { homePlugin } from "./plugin.ts";

const Id = str({ min: 1, max: 200 });
const Words = str({ min: 1, max: 200 });

export const Board = obj({
	workspace: Id,
	widget: Id,
	/** The answers that leave an ask open. */
	open: opt(arr(Words)),
	/** The answer that hides an ask for some days of a zone's calendar. */
	later: opt(obj({ answer: Words, days: int({ min: 1, max: 60 }), zone: Words })),
});
export type Board = Static<typeof Board>;

export const Settings = obj({
	top: opt(obj({ session: Id, title: opt(Words), board: opt(Board) })),
	/** An app's id, or with a picture of its own in the letters of glyphs.ts. */
	apps: opt(arr(union([Id, obj({ app: Id, glyph: arr(str({ max: 16 }), { max: 9 }) })]))),
});
export type Settings = Static<typeof Settings>;

export const REPORTER = homePlugin.id("settings-file");

export const SettingsFile = defineConfigFile({
	name: "hc.home.json",
	format: "jsonc",
	schema: Settings,
	display: {
		"/top/session": "value",
		"/top/title": "value",
		"/top/board/workspace": "value",
		"/top/board/widget": "value",
	},
	reporters: [REPORTER],
});
