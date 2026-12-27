// A point-in-time reading of native Durable facts. Missing fields are unknown, never defaults supplied by the UI.
import { bool, int, method, obj, opt, Session, SessionId, type Static, str } from "@earendil-works/pi-roam/v1";
import { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { ampiPlugin } from "../plugin.ts";

const positive = int({ min: 1, max: Number.MAX_SAFE_INTEGER });
const tokens = int({ min: 0, max: Number.MAX_SAFE_INTEGER });
export const Snapshot = obj({
	enabled: opt(bool()),
	reserveTokens: opt(tokens),
	keepRecentTokens: opt(tokens),
	backgroundTokens: opt(tokens),
	model: opt(str({ min: 1, max: 200 })),
	window: opt(positive),
	estimated: opt(tokens),
	through: opt(positive),
	last: opt(obj({ entry: positive, firstKept: opt(positive), reason: opt(str({ max: 32 })) })),
});
export type Snapshot = Static<typeof Snapshot>;
export const CompactStatus = ampiPlugin.remote("compact-status", {
	version: 1,
	params: { session: SessionId, conversation: ConversationKey },
	hostAddress: ({ session }) => Session({ session }),
	admission: obj({}),
	methods: { snapshot: method(obj({}), Snapshot) },
	ticks: { read: { gives: ["snapshot"] } },
});
