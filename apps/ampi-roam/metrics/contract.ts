// A worker reports its own committed originals. Only aggregate counts and exact source keys leave the index.
import {
	arr,
	bool,
	EpochMs,
	int,
	method,
	nul,
	num,
	obj,
	oneOf,
	opt,
	Server,
	SessionId,
	type Static,
	str,
	union,
} from "@earendil-works/pi-roam/v1";
import { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import type { EntryId } from "@earendil-works/pi-durable";
import { ampiPlugin } from "../plugin.ts";

const entry = int<EntryId>({ min: 1, max: Number.MAX_SAFE_INTEGER });
const through = int<EntryId | 0>({ min: 0, max: Number.MAX_SAFE_INTEGER });
const generation = str({ min: 36, max: 36 });
export const Bookmark = obj({ generation, through });
export type Bookmark = Static<typeof Bookmark>;
export const AvailableBookmark = union([Bookmark, nul()]);
export const BATCH_SIZE = 200;
const tokens = int({ min: 0, max: 1_000_000_000 });
export const MetricEvent = obj({
	entry,
	at: EpochMs,
	kind: oneOf("input", "assistant", "tool", "error", "other"),
	// Coding can reveal this original as a message. Never send its text.
	addressable: opt(bool()),
	usage: opt(
		obj({
			input: tokens,
			output: tokens,
			cacheRead: tokens,
			cacheWrite: tokens,
			cost: opt(num({ min: 0, max: 1_000_000_000 })),
		}),
	),
});
export type MetricEvent = Static<typeof MetricEvent>;
export const FeedBatch = obj({
	conversation: ConversationKey,
	generation,
	after: through,
	through,
	events: arr(MetricEvent, { max: BATCH_SIZE }),
});
export type FeedBatch = Static<typeof FeedBatch>;
export const FeedTrim = obj({
	conversation: ConversationKey,
	bookmark: Bookmark,
	through,
});
export type FeedTrim = Static<typeof FeedTrim>;
export const MetricsFeed = ampiPlugin.remote("metrics-feed", {
	version: 2,
	params: {},
	hostAddress: () => Server(),
	admission: obj({ session: SessionId }),
	methods: {
		bookmark: method(obj({ conversation: ConversationKey }), AvailableBookmark),
		index: method(FeedBatch, AvailableBookmark),
		trim: method(FeedTrim, AvailableBookmark),
	},
});

const count = int({ min: 0 });
// hour is the UTC hour start. at and entry point to the newest event, not necessarily a failure.
export const MetricBucket = obj({
	session: SessionId,
	conversation: ConversationKey,
	hour: EpochMs,
	at: EpochMs,
	entry,
	// Newest known message in this conversation and hour. Never substitute entry if absent.
	message: opt(entry),
	events: count,
	inputs: count,
	assistants: count,
	tools: count,
	errors: count,
	input: count,
	output: count,
	cacheRead: count,
	cacheWrite: count,
	cost: num({ min: 0 }),
	usageCount: count,
	costCount: count,
});
export type MetricBucket = Static<typeof MetricBucket>;
export const TimelineQuery = obj({ sessions: arr(SessionId, { max: 64 }) });
// Unlike the bucket link, these address the exact failed originals even after a later successful message.
export const MetricError = obj({
	session: SessionId,
	conversation: ConversationKey,
	entry,
	at: EpochMs,
});
export type MetricError = Static<typeof MetricError>;
export const MAX_ERRORS = 128;
export const TimelineResult = obj({
	errors: arr(MetricError, { max: MAX_ERRORS }),
	errorsTruncated: bool(),
	from: EpochMs,
	to: EpochMs,
	truncated: bool(),
	buckets: arr(MetricBucket, { max: 2048 }),
});
export type TimelineResult = Static<typeof TimelineResult>;
export const Metrics = ampiPlugin.remote("metrics", {
	version: 3,
	params: {},
	admission: obj({}),
	hostAddress: () => Server(),
	methods: { timeline: method(TimelineQuery, TimelineResult) },
});
