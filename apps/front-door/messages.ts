// The texts people read. "Chief of Staff" names the top session's role; the settings can call it something else.
import { homePlugin } from "./plugin.ts";

export const messages = homePlugin.messages({
	en: {
		app: "HC Home",
		top: "Chief of Staff",
		open: "Open Chief of Staff",
		openAlso: "CoS",
		waiting: (count: number) => (count === 0 ? "Nothing waiting for you" : `${count} waiting for you`),
		working: "Working",
		idle: "Idle",
		failed: "Stopped on an error",
		missing: "This session can't be opened. Check “top” in hc.home.json.",
		settings: "Settings",
		originalHome: "Original Home",
		apps: "Apps",
	},
});
