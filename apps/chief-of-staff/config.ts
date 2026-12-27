// `hc.cos.json` beside the Pi's other config files: which session the bell wakes, its mailbox, its clock. Read live: a
// saved edit applies without a reload. The mailbox key is a command that prints it, never the key.
import { arr, map, obj, oneOf, opt, type Static, str, union } from "@earendil-works/pi-roam/v1";
import { defineConfigFile } from "@earendil-works/pi-roam/v1/server";
import { cosPlugin } from "./plugin.ts";

export const DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const;

const TimeOfDay = str({ pattern: "^([01][0-9]|2[0-3]):[0-5][0-9]$" });
const Prompt = str({ min: 1, max: 4000 });

/** One wake-up: at times of the day in a named time zone, at an interval, or once. */
export const Wake = union([
	obj({
		at: arr(TimeOfDay, { min: 1 }),
		zone: str({ min: 1 }),
		days: opt(arr(oneOf(...DAYS), { min: 1 })),
		prompt: Prompt,
	}),
	obj({ every: str({ pattern: "^[1-9][0-9]{0,4}[mhd]$" }), prompt: Prompt }),
	// With its offset, so that it names one moment wherever it is read.
	obj({
		once: str({ pattern: "^\\d{4}-\\d\\d-\\d\\dT\\d\\d:\\d\\d(:\\d\\d)?(Z|[+-]\\d\\d:\\d\\d)$" }),
		prompt: Prompt,
	}),
]);
export type Wake = Static<typeof Wake>;

const Mailbox = obj({
	url: str({ pattern: "^https?://[^/@]+$" }),
	key: str({ pattern: "^!.", max: 2000 }),
});
export type Mailbox = Static<typeof Mailbox>;

export const Settings = obj({ session: str({ min: 1 }), mailbox: opt(Mailbox), clock: opt(map(Wake)) });
export type Settings = Static<typeof Settings>;

export const REPORTER = cosPlugin.id("bell");

export const SettingsFile = defineConfigFile({
	name: "hc.cos.json",
	format: "jsonc",
	schema: Settings,
	display: { "/session": "value", "/mailbox/url": "value", "/mailbox/key": "present", "/clock/*": "present" },
	reporters: [REPORTER],
});
