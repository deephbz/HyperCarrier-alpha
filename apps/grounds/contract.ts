// The Grounds kind: everything a person has going, on one map that stays put. Two maps of flat keys: `facts`, which
// agents write, and `hand`, what the person did. Neither side writes the other's. The page draws from these two alone.
import { admin, arr, bool, editor, type IdOf, int, map, method, nul, obj, oneOf, opt, participant, SessionId, type Static, str, union, unknown } from "@earendil-works/pi-roam/v1";
import { messages } from "./messages.ts";
import { groundsPlugin } from "./plugin.ts";

// ---------- facts: `<kind>:<id>`, and the bare keys `meta`, `slots`, `traces` ----------
// Days are `YYYY-MM-DD`; moments are ISO in UTC. A field that is not known is left out, never empty.

/** A Field: `area:<id>`. Its place on the map lasts. */
export type Area = { name: string; row: number; col: number; line?: string; changed?: string; raised?: string };
export type State = "go" | "oth" | "stop" | "idea";
/** A plant: `item:<id>`. `n`: its lasting place in the lists. `raised`: the rule that puts it first. */
export type Item = {
	n: number; area: string; kind: "project" | "matter"; state: State; title: string; source: string;
	purpose?: string; next?: string; due?: string; doubt?: string; last?: string;
	/** `[day, text, where it is from]`, newest first. */
	story?: [string, string, string][];
	/** What it said before, newest first, at most 12: `[moment, { field: value before }]`. */
	past?: [string, Record<string, string>][];
	born?: string; changed?: string; raised?: string; theme?: true;
	links?: { garden?: { session: string; garden: string } };
};
/** `rule:<id>`, the person's words. `raises`: ids of Fields or plants, by spaces. `scope`: `all` or such an id. */
export type Rule = { n: number; date: string; scope: string; by: "said" | "agreed"; words: string; raises?: string };
export type Source = { n: number; name: string; read_to?: string; gap?: string };
/** What the person poured in and what became of it: `dump:<id>`, the newest 20. */
export type Dump = { at: string; words?: string; reply: string };
/** `log:<n>`, the newest 200 that are news. `target`: `<kind>:<id>`, or `forgotten`. `rev`: the change it belongs to, for `undo`. */
export type Log = { at: string; target: string; area?: string; change: string; why: string; via?: string; rev: number };
/** A Keeper's corner: `lane:<id>`. `lead`: the session that looks after Field `area`. */
export type Lane = { name: string; area: string; lead: string | null; doing: string; row: number; at?: string };
export type Kind = "choose" | "do" | "decided" | "done" | "found";
/** What an agent puts before the person: `entry:<lane>/<id>`. `at`: when what it tells last changed. `core/entries.ts` says what each kind needs. */
export type Entry = {
	kind: Kind; title: string; lane: string; n: number; area: string; row: number; col: number; at: string; item?: string | string[]; checked?: string;
	suggest?: string; options?: { name: string; gain: string; cost: string }[]; hard?: string; soft?: string; brief?: string;
	by?: string; from?: string; stalls?: string; time?: string; how?: string; late?: string; why?: string; undo?: string;
	before?: string; after?: string; where?: string; waits?: string; risk?: string; text?: string; source?: string;
};
/** The long-term themes of One Mile at a Time (`slots`), in the person's words, and the plants that feed them. */
export type Slot = { id: string; name: string; words: string; lead?: string; ends?: true; strands: [string, string[]][] };
/** Evidence of where time went (`traces`): day, then a Field's id, `s:<theme>` or `other`, then a count. No day: unknown. */
export type Traces = Record<string, Record<string, number>>;
/** `rev` counts the changes. `chief`: the session that keeps the whole. `sample`: an invented example stands here. */
export type Meta = { title: string; updated: string; rev: number; chief: string | null; sample?: true };

// ---------- hand: `<kind>:<id>`, and the bare keys `place`, `settings` ----------
/** What the page writes with `put`. `sent` on a note, an edit or a finished plant is the server's; words that change are unsent again. */
export const PAGE_KEYS = ["ans", "belongs", "did", "done", "draft", "edit", "judge", "note", "plan", "quiet", "seen", "steps", "worth"] as const;
export const PAGE_BARE = ["place", "settings"] as const;
/** `settings`. `mask`: lists hide amounts and account numbers. */
export type Settings = { mask?: boolean };
/** `note:<id>`. `plant`: an item's id, `f:<area>`, or null for the whole. */
export type Note = { id: string; plant: string | null; title: string; view: string; quote?: string; text: string; at: string; sent?: string };
/** `edit:<item>|<field>`: the person's words over the agents'. */
export type Edit = { title?: string; was: string; text: string; at: string; sent?: string };
/** `done:<item>`: the person says that it is done, or, with `back`, that it is not after all. `sent` is the server's. */
export type Done = { at: string; back?: boolean; sent?: string };
/** `said:<lane>/<id>`, written by `send`. `sent`: when it reached the session; absent: it did not yet, send again. */
export type Said = { at: string; option?: string; words?: string; by: string; sent?: string };
/** `sent:<id>`, written by `send`: poured in, nothing became of it yet. A `dump` in a change takes it away. */
export type Poured = { at: string; by: string; text: string; sent?: string };
/** `taken:<entry or note id>`, written by agents: what became of the person's word. */
export type Taken = { at: string; what: string };

/** The answers to a `do`, the same for every agent. The first and the last close it. */
export const DO = { done: "Done", part: "Part done", later: "Remind me later", no: "Will not do" } as const;

// ---------- methods ----------
const Key = str({ min: 1, max: 200 });
const Id = str({ min: 1, max: 130 });
const Line = str({ min: 1, max: 300 });
const Text = str({ max: 40_000 });
/** What the person hands over. It is kept first, delivered second: when no session could be reached the words stay, without `sent`. */
export const Sending = union([
	obj({ kind: oneOf("dump"), id: Id, words: str({ min: 1, max: 40_000 }), viewing: opt(obj({ area: opt(Id), item: opt(Id) })) }),
	/** `option`: one of the entry's, one of `DO`, or left out for words alone. */
	obj({ kind: oneOf("answer"), entry: Id, option: opt(Line), words: opt(Text) }),
	/** Notes, edits and finished plants by their keys (`note:…`, `edit:…`, `done:…`): one message to each session they concern. */
	obj({ kind: oneOf("notes"), keys: arr(Key, { min: 1, max: 300 }) }),
	obj({ kind: oneOf("withdraw"), note: Id }),
	/** Asks for the source of a line of the plant's story. */
	obj({ kind: oneOf("open"), item: Id, ref: Line }),
]);
export type Sending = Static<typeof Sending>;

const TakenRows = opt(arr(obj({ id: Id, what: str({ min: 1, max: 1_000 }) }), { max: 300 }));
const Rows = opt(arr(unknown(), { max: 1_000 }));
/** A change by an agent: all or nothing. `core/change.ts` says what each part takes. */
export const Change = obj({
	why: str({ min: 1, max: 1_000 }), base: opt(int({ min: 0 })), import: opt(bool()),
	areas: Rows, items: Rows, happened: Rows, rules: Rows, sources: Rows, slots: Rows, lanes: Rows, traces: opt(unknown()),
	drop: opt(arr(Id, { max: 500 })), dump: opt(obj({ id: Id, words: opt(Text), reply: str({ min: 1, max: 2_000 }) })),
	taken: TakenRows,
});
export type Change = Static<typeof Change>;
/** Everything a Keeper has before the person now: an entry left out is gone. */
export const Publish = obj({ lane: Id, doing: opt(Line), entries: arr(unknown(), { max: 100 }), taken: TakenRows });
export const Changed = obj({ rev: int(), changed: arr(str()) });
/** Without anything: the outline and what is open. */
export const Look = obj({ ids: opt(arr(Id, { max: 200 })), area: opt(Id), text: opt(Line), log: opt(int({ min: 1, max: 200 })) });
/** What the calling session is here. */
export const Post = obj({ chief: bool(), lanes: arr(str()) });

export const GroundsKind = groundsPlugin.thing("grounds", {
	version: 1,
	make: { atLeast: { people: admin, agents: editor } },
	state: { facts: map(unknown()), hand: map(unknown()), post: Post },
	methods: {
		/** Writes the person's own keys, `null` clears: all or nothing. */
		put: method(obj({ changes: map(unknown()) }), nul()),
		/** Answers the sessions it reached. The same `requestId` places nothing twice. */
		send: method(obj({ requestId: str({ min: 1, max: 100 }), what: Sending }), obj({ to: arr(SessionId) })),
		/** Who keeps the whole (`lane` null) or a Field; `session` null: nobody. */
		appoint: method(obj({ lane: union([Id, nul()]), session: union([SessionId, nul()]) }), nul()),
		/** Takes back change `rev`; refused when something it changed has changed since. */
		undo: method(obj({ rev: int({ min: 1 }) }), Changed),
		/** `sample` shows an invented example, refused once anything real stands here; `clear` takes it away whole. */
		start: method(obj({ kind: oneOf("sample", "clear") }), nul()),
		/** A whole Grounds kept elsewhere (a history's `grounds.json` and `hand.json`), into one where nothing real stands. */
		bring: method(obj({ facts: map(unknown()), hand: map(unknown()) }), Changed),
		/** All a plant ever said, newest first: `[moment, why, { field: value before }]`. */
		past: method(obj({ item: Id }), arr(unknown())),
		look: method(Look, unknown()),
		change: method(Change, Changed),
		publish: method(Publish, Changed),
		/** Erases the text everywhere here, all versions too, only at the person's word: `words` quotes them and is not kept. */
		forget: method(obj({ ids: arr(Id, { min: 1, max: 50 }), words: Line }), obj({ rev: int(), mentions: arr(str()) })),
	},
	ticks: {
		read: { label: messages.message("tickRead"), gives: ["facts", "hand", "past"], atLeast: admin, for: "people" },
		write: { label: messages.message("tickWrite"), gives: ["read", "put", "send", "appoint", "undo", "start", "bring"], atLeast: admin, for: "people" },
		/** Any session below holds it; the code lets in the chief and the Keepers, each to their own part. */
		keep: { label: messages.message("tickKeep"), gives: ["post", "look", "change", "publish", "bring", "forget"], atLeast: participant, for: "agents" },
	},
	input: obj({ chief: opt(union([SessionId, nul()])) }),
});
export type GroundsId = IdOf<typeof GroundsKind>;
export const GroundsView = groundsPlugin.view("grounds");

/** One Grounds and what waits in it, for the app to find it and for a count elsewhere. */
export const GroundsCard = obj({
	grounds: str(), workspace: str(), title: str(), sample: bool(), chief: union([str(), nul()]),
	/** `starts`: the day it comes to the front, "" for at once; `null`: it presses nobody. */
	asks: arr(obj({ id: str(), title: str(), by: union([str(), nul()]), from: union([str(), nul()]), stalls: union([str(), nul()]), starts: union([str(), nul()]) })),
});
export type GroundsCard = Static<typeof GroundsCard>;

/** The person's words in the transcript of the session they went to. */
export type SentData = { readonly grounds: string; readonly lines: { readonly title: string; readonly text: string; readonly quote?: string }[] };
export const SentEntry = groundsPlugin.entry<SentData>("sent");
