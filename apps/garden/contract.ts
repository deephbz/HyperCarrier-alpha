// The garden kind: one evergreen page in a session. Its agents tend it, a person ticks, notes and edits passages. The
// history is a git repository on the server's machine; the state here is what the page shows of it.
import {
	arr, bool, editor, type IdOf, int, method, nul, obj, oneOf, opt, participant, type Static, str, union, unknown, viewer,
} from "@earendil-works/pi-roam/v1";
import type { Garden } from "./core/model.ts";
import { messages } from "./messages.ts";
import { gardenPlugin } from "./plugin.ts";

const PartId = str({ min: 1, max: 48 });
export const TurnRef = obj({ session: str({ max: 64 }), conversation: str({ max: 32 }), entry: int({ min: 1 }) });
export const ChangeRow = obj({ id: PartId, touch: oneOf("new", "changed", "removed"), what: arr(str({ max: 40 })) });

/** Words of the person's that the gardener changed, and why. */
const Override = obj({ part: PartId, why: str({ min: 1, max: 500 }) });

/** A commit as the page shows it. `n` counts from 1; `code` its git name. */
export const CommitRow = obj({
	n: int({ min: 1 }),
	code: str({ max: 64 }),
	at: int(),
	by: oneOf("gardener", "person"),
	who: str({ max: 200 }),
	message: str({ max: 500 }),
	turn: union([TurnRef, nul()]),
	changed: arr(ChangeRow),
	/** Parts where the gardener changed the person's own words, and why. */
	overrode: arr(Override),
	/** The notes it takes up. */
	resolves: arr(str({ max: 40 })),
});
export type CommitRow = Static<typeof CommitRow>;

/** A person's note on a part, or on words in it: a draft until they send, then open until a commit takes it up. */
export const NoteRow = obj({
	id: str({ max: 40 }),
	part: union([PartId, nul()]),
	quote: str({ max: 2_000 }),
	text: str({ min: 1, max: 4_000 }),
	at: int(),
	state: oneOf("draft", "sent", "done"),
	/** The commit that took it up. */
	n: union([int({ min: 1 }), nul()]),
});
export type NoteRow = Static<typeof NoteRow>;

export const GardenState = obj({
	n: int({ min: 0 }),
	/** `Garden` of core/model.ts. */
	garden: unknown(),
	/** The newest commits, newest first. */
	log: arr(CommitRow),
	notes: arr(NoteRow),
	/** The part a person is editing: the gardener leaves it alone until then. */
	editing: union([obj({ part: PartId, until: int() }), nul()]),
	/** The person's own words that stand in it. */
	kept: arr(obj({ id: PartId, what: oneOf("text", "title", "pick", "answer"), value: str({ max: 20_000 }) })),
	/** The newest commit of a person's the gardener was told of. */
	told: int({ min: 0 }),
	/** The folder of its repository on the server's machine, whole: what a person copies into a project. */
	path: str({ max: 1_000 }),
	/** The repository's folder, below the gardens' folder. */
	folder: str({ max: 200 }),
});
export type GardenState = Omit<Static<typeof GardenState>, "garden"> & { garden: Garden };

export const Edits = arr(obj({ old: str({ min: 1, max: 100_000 }), new: str({ max: 100_000 }) }), { min: 1, max: 100 });
export const Source = str({ min: 1, max: 256 * 1024 });
export const TendFields = {
	message: str({ min: 1, max: 200 }),
	edits: opt(Edits),
	source: opt(Source),
	/** JSON text: what the code reads as `data` from now on. */
	data: opt(str({ max: 512 * 1024 })),
	removes: opt(arr(PartId, { max: 200 })),
	moves: opt(bool()),
	overrides: opt(arr(Override, { max: 100 })),
	resolves: opt(arr(str({ max: 40 }), { max: 100 })),
};
const Changed = arr(str({ max: 1_000 }));
const OpenNotes = arr(obj({ id: str({ max: 40 }), part: union([PartId, nul()]), quote: str({ max: 2_000 }), text: str({ max: 4_000 }) }));
/** What a tending answers. */
export const Tended = obj({
	n: int({ min: 1 }),
	changed: arr(ChangeRow),
	/** What the person changed since the gardener last looked: the garden's code already holds it. */
	person: Changed,
	/** Their notes nobody took up yet. */
	notes: OpenNotes,
});
export type Tended = Static<typeof Tended>;

/** The code, and what the gardener was not told yet. */
export const ReadAnswer = obj({ n: int(), source: str(), notes: OpenNotes, person: Changed });

export const Touch = union([
	obj({ id: PartId, state: oneOf("todo", "doing", "done") }),
	obj({ id: PartId, pick: union([PartId, nul()]) }),
	obj({ id: PartId, answer: str({ min: 1, max: 1_000 }) }),
	obj({ id: PartId, title: str({ min: 1, max: 200 }) }),
	obj({ id: PartId, n: int({ min: 0, max: 1_000 }), was: str({ max: 20_000 }), text: str({ max: 20_000 }) }),
]);

export const GardenKind = gardenPlugin.thing("garden", {
	version: 1,
	make: { atLeast: editor, for: "agents" },
	state: { now: GardenState },
	methods: {
		/** The code as it stands. */
		readSource: method(obj({}), ReadAnswer),
		tendIt: method(obj({ ...TendFields, turn: opt(TurnRef) }), Tended),
		touch: method(obj({ touch: Touch }), nul()),
		/** Says which part the caller edits, again at least every minute; `null` when done. */
		edit: method(obj({ part: union([PartId, nul()]) }), nul()),
		note: method(obj({ part: union([PartId, nul()]), quote: str({ max: 2_000 }), text: str({ min: 1, max: 4_000 }) }), nul()),
		dropNote: method(obj({ id: str({ max: 40 }) }), nul()),
		/** Sends the drafts, and what the person changed, to the session's main agent as one message of theirs. */
		send: method(obj({ requestId: str({ min: 1, max: 100 }) }), nul()),
		/** The garden as commit `n` left it. */
		version: method(obj({ n: int({ min: 1 }) }), obj({ garden: unknown() })),
	},
	ticks: {
		read: { label: messages.message("tickRead"), gives: ["now", "version"], atLeast: viewer },
		write: { label: messages.message("tickWrite"), gives: ["read", "touch", "edit", "note", "dropNote", "send"], atLeast: participant, for: "people" },
		tend: { label: messages.message("tickTend"), gives: ["read", "readSource", "tendIt"], atLeast: editor, for: "agents" },
	},
	input: obj({ source: Source, data: TendFields.data, message: str({ min: 1, max: 200 }), turn: opt(TurnRef) }),
});
export type GardenId = IdOf<typeof GardenKind>;

export const GardenView = gardenPlugin.view("garden");

/** The line a tending leaves in the transcript, where it happened: people see it, the model does not. */
export type TendedData = { readonly garden: string; readonly n: number; readonly message: string; readonly parts: { id: string; number: string; title: string; touch: string }[] };
export const TendedEntry = gardenPlugin.entry<TendedData>("tended");
/** A person's notes and changes, as their message. */
export type SentData = { readonly garden: string; readonly notes: { part: string; quote: string; text: string }[]; readonly changes: string[] };
export const SentEntry = gardenPlugin.entry<SentData>("sent");

/** Every garden of this Pi, each as its own summary: what a page over all of them reads. */
export const GardenCard = obj({
	garden: str(),
	session: str(),
	title: str(),
	now: union([str(), nul()]),
	asks: arr(obj({ id: str(), title: str(), by: union([str(), nul()]) })),
	parts: int(),
	done: int(),
	at: int(),
	last: str(),
});
export type GardenCard = Static<typeof GardenCard>;
