// Only this worker constructs chapter receipts. Pages may request a build, never submit a receipt.
import {
	arr,
	bool,
	int,
	map,
	method,
	nullable,
	obj,
	oneOf,
	opt,
	type Schema,
	Server,
	Session,
	SessionId,
	type Static,
	str,
	unknown,
	union,
} from "@earendil-works/pi-roam/v1";
import { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { ampiPlugin } from "../plugin.ts";
import type { ArcReceipt, UsageSeries } from "./shared.ts";

const address = { session: SessionId, conversation: ConversationKey };
const count = int({ min: 0, max: Number.MAX_SAFE_INTEGER });
const target = str({ min: 1, max: 256 });
const requestId = str({ min: 1, max: 80 });
const pinned = {
	provider: target,
	model: target,
	through: count,
	fingerprint: str({ min: 64, max: 64 }),
	revision: count,
};
const action = { ...pinned, requestId, rebuild: bool() };
export const Preview = obj({ ...pinned, providerName: str(), count });
export type Preview = Static<typeof Preview>;
// A reason only, never history text. null stays an unexplained failure.
export const PreviewUnavailable = obj({
	unavailable: oneOf("history-too-large", "no-model", "no-access", "busy"),
});
export type PreviewUnavailable = Static<typeof PreviewUnavailable>;
const PreviewAnswer = nullable(union([Preview, PreviewUnavailable]));
export const BuildInput = obj(action);
export type BuildInput = Static<typeof BuildInput>;
const states = [
	"done",
	"partial",
	"busy",
	"uncertain",
	"failed",
	"stale",
	"empty",
] as const;
export const BuildResult = obj({ status: oneOf(...states), revision: count });
export type BuildResult = Static<typeof BuildResult>;
// The construction core validates the nested model answer before it produces these worker-only projections.
export const ChapterSnapshot = obj({
	revision: count,
	receipt: opt(unknown() as Schema<ArcReceipt>),
	series: opt(unknown() as Schema<UsageSeries>),
	origins: map(str()),
	unpriced: arr(count),
	status: oneOf(...states, "building"),
	count,
	through: count,
	requestId,
});
export type ChapterSnapshot = Static<typeof ChapterSnapshot>;
const worker = {
	version: 1,
	params: address,
	hostAddress: ({ session }: { session: SessionId }) => Session({ session }),
	admission: obj({}),
};
export const ChapterReader = ampiPlugin.remote("chapter-reader", {
	...worker,
	state: { snapshot: nullable(ChapterSnapshot) },
	ticks: { read: { gives: ["snapshot"] } },
});
export const ChapterWriter = ampiPlugin.remote("chapter-writer", {
	...worker,
	methods: {
		preview: method(obj({}), PreviewAnswer),
		build: method(BuildInput, BuildResult),
	},
});
export const ChapterBuild = ampiPlugin.remote("chapter-build", {
	version: 1,
	params: {},
	admission: obj({}),
	hostAddress: () => Server(),
	methods: {
		preview: method(obj(address), PreviewAnswer),
		build: method(obj({ ...address, ...action }), BuildResult),
	},
});

// The Overview's Needs-you counts, read from saved receipts only: no model call, no history load.
// The server keeps each conversation's head from the Build it mediated, so stopped sessions still count.
const head = {
	needs: count,
	/** The oldest open Needs-you point's first message time (ISO), or null when nothing needs the owner. */
	oldestAt: nullable(str()),
	builtAt: str(),
	/** The native entry the receipt's source ended at. */
	through: count,
	/** The worker snapshot's revision: a late write of an older Build never replaces a newer head. */
	revision: count,
};
export const NeedsRow = obj({
	session: SessionId,
	conversation: ConversationKey,
	...head,
	/** The conversation has entries after `through`; null when its worker is not running, so nobody checked. */
	stale: nullable(bool()),
});
export type NeedsRow = Static<typeof NeedsRow>;
export const NEEDS_LIMITS = { heads: 500, sessions: 100, conversations: 20, timeoutMs: 3000 } as const;
export const NeedsOverview = obj({
	sessions: arr(NeedsRow),
	/** Running workers that checked staleness for their session's rows. */
	checked: count,
	/** Sessions with saved heads whose worker is not running: counted, staleness not checked (stale: null). */
	notRunning: count,
	/** Running workers that did not answer within the bound: counted, staleness not checked. */
	unanswered: count,
	/** More saved heads or readable sessions exist than the bounds read. */
	truncated: bool(),
});
export type NeedsOverview = Static<typeof NeedsOverview>;
/** Owner only, on the server. */
export const ChapterOverview = ampiPlugin.remote("chapter-overview", {
	version: 1,
	params: {},
	admission: obj({}),
	hostAddress: () => Server(),
	methods: { needs: method(obj({}), NeedsOverview) },
});
export const NeedsHead = obj({ conversation: ConversationKey, ...head, stale: bool() });
export type NeedsHead = Static<typeof NeedsHead>;
/** Server only, on the session worker: its saved receipts' heads, archived conversations left out. */
export const ChapterNeeds = ampiPlugin.remote("chapter-needs", {
	version: 1,
	params: { session: SessionId },
	hostAddress: ({ session }) => Session({ session }),
	admission: obj({}),
	methods: {
		heads: method(obj({}), obj({ heads: arr(NeedsHead), truncated: bool() })),
		/** One conversation's head after a Build; null when it has no saved receipt or is unreachable. */
		head: method(obj({ conversation: ConversationKey }), nullable(NeedsHead)),
	},
});
