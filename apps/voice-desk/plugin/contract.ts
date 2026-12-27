// The Voice Desk app's id, and the owner-only object it reads voice usage from.
import { arr, bool, EpochMs, int, method, nul, obj, Server, str, union } from "@earendil-works/pi-roam/v1";
import { voicePlugin } from "./plugin.ts";

export const VoiceDeskApp = voicePlugin.app("desk");

const Tally = { seconds: int({ min: 0 }), liveSeconds: int({ min: 0 }), duplexSeconds: int({ min: 0 }), gemini4Seconds: int({ min: 0 }), calls: int({ min: 0 }), messages: int({ min: 0 }) };

/** Totals over the kept logs, and the same by the day (this Mac's) a call began or a message was sent, newest first. */
export const Usage = obj({
	since: union([nul(), EpochMs]),
	inCall: bool(),
	total: obj(Tally),
	/** GPT Live seconds in the last five hours and the last seven days. */
	recent: obj({ fiveHours: int({ min: 0 }), week: int({ min: 0 }) }),
	days: arr(obj({ day: str(), ...Tally })),
});

export const VoiceUsage = voicePlugin.remote("usage", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	state: { ready: bool() },
	methods: { read: method(obj({}), Usage) },
});
