// The Grounds on the server. Each change is worked out on the maps as they stand, written in one commit of the store, and
// kept in git after it. One Grounds changes one step at a time.
import { join } from "node:path";
import { BACKGROUND_CONTEXT, type Ctx, contribute, defineFacet, forbidden, invalid, type PiRoamPrincipal, reportError, type SessionId } from "@earendil-works/pi-roam/v1";
import { admitOwner, ServerRuntime, thingServer } from "@earendil-works/pi-roam/v1/server";
import { AllGrounds } from "./all.ts";
import { type Entry, type GroundsCard, type GroundsId, GroundsKind, type Item, type Lane, type Done, type Meta, type Note, PAGE_BARE, PAGE_KEYS, type Poured, type Said, type Sending } from "./contract.ts";
import { type By, brought, changed, meta, type Now, type Outcome, published, undone } from "./core/change.ts";
import { cleared, GONE, mentions, without } from "./core/forget.ts";
import * as history from "./core/history.ts";
import { isOpen, look, starts } from "./core/look.ts";
import { sampleAt } from "./core/sample.ts";
import { type Records, Refused, Step } from "./core/step.ts";
import { deliver, pieces } from "./deliver.ts";
import { groundsPlugin } from "./plugin.ts";
import { ERASED, GroundsStore, serveStore } from "./store.ts";

/** The person's own marks go to git together, at most once in this time. */
const GATHER_MS = 60_000;
const HAND_MOST = 4 * 1024 * 1024, VALUE_MOST = 64 * 1024;

type Both = { readonly facts: Records; readonly hand: Records };
/** The changes of one Grounds, one after another. */
const turns = new Map<string, Promise<unknown>>();
function inTurn<T>(grounds: string, work: () => Promise<T>): Promise<T> {
	const next = (turns.get(grounds) ?? Promise.resolve()).catch(() => {}).then(work);
	turns.set(grounds, next);
	void next.catch(() => {}).finally(() => turns.get(grounds) === next && turns.delete(grounds));
	return next;
}

const refused = (error: unknown): never => {
	throw error instanceof Refused ? invalid("args", `grounds: ${error.message}`) : error;
};
const now = (): Now => {
	const at = new Date();
	return { at: at.toISOString(), day: `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, "0")}-${String(at.getDate()).padStart(2, "0")}` };
};
export default defineFacet((host) => {
	let runtime: { readonly value: ServerRuntime } | undefined;
	contribute(host, groundsPlugin.id("folder"), (self) => {
		runtime = self.registry(ServerRuntime);
	});
	const folder = (grounds: string) => join(runtime!.value.dataDir, "grounds", `grounds-${grounds.slice(-12).toLowerCase()}`);
	serveStore(host);

	const gathering = new Map<string, NodeJS.Timeout>();
	/** The history follows the state; what it misses, the next commit holds. */
	const keep = (grounds: string, { facts, hand }: Both, message: string, author: string, note: history.Note) => {
		clearTimeout(gathering.get(grounds));
		gathering.delete(grounds);
		return history.commit(folder(grounds), facts, hand, message, author, note).catch((error: unknown) => reportError("grounds: the history could not be written", error));
	};
	const gather = (grounds: string, who: string) => {
		if (gathering.has(grounds)) return;
		const timer = setTimeout(() => void inTurn(grounds, () => runtime!.value.host.root(async (root) => {
			gathering.delete(grounds);
			const store = await root.get(GroundsStore, {});
			const [facts, hand] = [await store.facts.get(grounds, root), await store.hand.get(grounds, root)];
			if (facts !== undefined) await keep(grounds, { facts, hand: hand ?? {} }, "The person's own marks", who, { rev: 0, by: "person", keys: [] });
		}, BACKGROUND_CONTEXT)).catch((error: unknown) => reportError("grounds: the person's marks", error)), GATHER_MS);
		timer.unref();
		gathering.set(grounds, timer);
	};

	thingServer(host, GroundsKind, {
		making: async ({ thing, workspace, input, by }, ctx) => {
			const chief = input.chief ?? (by.kind === "agent" ? by.session : null);
			const facts = { meta: { title: "Grounds", updated: now().at, rev: 0, chief } satisfies Meta };
			await (await ctx.get(GroundsStore, {})).write({ grounds: thing, facts, hand: {}, card: card(thing, workspace, { facts, hand: {} }) }, ctx);
			await keep(thing, { facts, hand: {} }, "Begun", "Grounds", { rev: 0, by: "person", keys: [] });
		},
		// Its history stays on the disk: a person may still want it.
		deleted: async (thing, ctx) => {
			clearTimeout(gathering.get(thing));
			gathering.delete(thing);
			await (await ctx.get(GroundsStore, {})).clear({ grounds: thing }, ctx);
		},
		implement: ({ thing, caller, self }) => {
			const store = self.get(GroundsStore, {});
			const facts = store.facts.at(thing), hand = store.hand.at(thing);
			const cards = self.liveQuery(store.cards.all, {}, { first: 100 });
			const both = (): Both => ({ facts: facts.value, hand: hand.value });
			const write = async (next: Both, ctx: Ctx<PiRoamPrincipal>) => {
				const at = cards.value.rows.find((one) => one.grounds === thing)?.workspace ?? "";
				await store.write({ grounds: thing, facts: next.facts as never, hand: next.hand as never, card: card(thing, at, next) }, ctx);
			};
			const name = (ctx: Ctx<PiRoamPrincipal>) => (ctx.principal?.kind === "person" ? ctx.principal.name : "Someone");
			/** Something stands here that is no example. */
			const real = () => !meta(facts.value).sample && Object.keys(facts.value).some((key) => key !== "meta" && key !== ERASED && !key.startsWith("log:"));
			const post = (): { chief: boolean; lanes: string[] } => ({
				chief: caller.kind === "agent" && meta(facts.value).chief === caller.session,
				lanes: caller.kind === "agent" ? new Step(facts.value).of<Lane>("lane").filter(([, lane]) => lane.lead === caller.session).map(([id]) => id) : [],
			});
			/** The part the calling session plays now. */
			const placed = (): By & { session: string } => {
				const mine = post();
				if (caller.kind !== "agent" || (!mine.chief && mine.lanes.length === 0)) throw forbidden("grounds: this session keeps nothing here; the person says in Grounds which session keeps the whole or a Field");
				return { ...mine, session: caller.session };
			};
			/** Works a change out, writes it, and keeps it. */
			const change = (why: string, by: By & { session: string }, work: (on: Both) => Outcome, ctx: Ctx<PiRoamPrincipal>) => inTurn(thing, async () => {
				const on = meta(facts.value).sample ? cleared(facts.value, hand.value) : both();
				let out: Outcome;
				try {
					out = work(on);
				} catch (error) {
					return refused(error);
				}
				const hands = [...out.hand.patch.keys()];
				if (out.keys.length === 0 && hands.length === 0) return { rev: meta(facts.value).rev, changed: [] };
				const next = { facts: out.facts.whole(), hand: out.hand.whole() };
				await write(next, ctx);
				await keep(thing, next, why, by.chief ? "Chief" : "Keeper", { rev: out.keys.length === 0 ? 0 : out.rev, by: "agent", keys: out.keys, session: by.session });
				return { rev: out.rev, changed: [...out.keys, ...hands] };
			});
			return {
				facts: () => facts,
				hand: () => hand,
				post: () => self.derive([facts], () => post()),
				put: ({ changes }, ctx) => inTurn(thing, async () => {
					const h = new Step(hand.value);
					const bad: string[] = [];
					for (const [key, value] of Object.entries(changes)) {
						const problem = putProblem(key, value);
						if (problem !== undefined) { bad.push(problem); continue; }
						if (value === null) {
							h.set(key, undefined);
							if (/^(note|edit):/.test(key)) h.set(`taken:${key.slice(5)}`, undefined);
						} else if (/^(note|edit):/.test(key)) {
							// Other words than those that went are not sent.
							const { sent: _theirs, ...rest } = value as Note, old = h.get<Note>(key);
							h.set(key, old?.sent === undefined || old.text !== rest.text ? rest : { ...rest, sent: old.sent });
						} else h.set(key, value);
					}
					if (bad.length > 0) return refused(new Refused(bad));
					if (h.patch.size === 0) return null;
					const next = { facts: facts.value, hand: h.whole() };
					const size = JSON.stringify(next.hand).length;
					if (size > HAND_MOST && size > JSON.stringify(hand.value).length) return refused(new Refused(["too much is kept here; remove old notes first"]));
					await write(next, ctx);
					gather(thing, name(ctx));
					return null;
				}),
				send: async ({ requestId, what }, ctx) => {
					const at = now().at, by = name(ctx);
					const kept = await inTurn(thing, async () => {
						const f = new Step(facts.value), h = new Step(hand.value);
						const problem = keepWords(what, f, h, at, by);
						if (problem !== undefined) return refused(new Refused([problem]));
						const next = { facts: facts.value, hand: h.whole() };
						if (h.patch.size > 0) await write(next, ctx);
						return next;
					});
					const all = pieces(kept.facts, kept.hand, what);
					let got: Awaited<ReturnType<typeof deliver>>;
					try {
						got = await deliver({ host: runtime!.value.host, grounds: thing, chief: meta(kept.facts).chief, requestId }, all, ctx);
					} catch (error) {
						gather(thing, by);
						throw error;
					}
					await inTurn(thing, async () => {
						const h = new Step(hand.value);
						for (const key of got.flatMap((one) => one.keys)) {
							const value = h.get<object>(key);
							// What was said anew meanwhile was not delivered.
							if (value !== undefined && JSON.stringify(value) === JSON.stringify(kept.hand[key])) h.set(key, key.startsWith("done:") && (value as Done).back ? undefined : { ...value, sent: at });
						}
						if (what.kind === "withdraw") for (const kind of ["note", "taken"]) h.set(`${kind}:${what.note}`, undefined);
						const next = { facts: facts.value, hand: h.whole() };
						if (h.patch.size > 0) await write(next, ctx);
						await keep(thing, next, `The person ${what.kind === "dump" ? "poured something in" : what.kind === "answer" ? "answered" : what.kind === "notes" ? "sent notes" : what.kind === "open" ? "asked for a source" : "took a note back"}`, by, { rev: 0, by: "person", keys: [] });
					});
					return { to: got.map((one) => one.to) };
				},
				appoint: ({ lane, session }, ctx) => inTurn(thing, async () => {
					const f = new Step(facts.value), last = meta(facts.value), at = now().at, rev = last.rev + 1;
					if (lane === null) f.set("meta", { ...last, chief: session, updated: at, rev });
					else {
						const old = f.get<Lane & { rev?: number }>(`lane:${lane}`) ?? (f.has(`area:${lane}`) ? { name: f.get<{ name: string }>(`area:${lane}`)!.name, area: lane, doing: "", row: f.get<{ row: number }>(`area:${lane}`)!.row } : undefined);
						if (old === undefined) return refused(new Refused([`there is no Field ${lane}`]));
						f.set(`lane:${lane}`, { ...old, lead: session, rev });
						f.set("meta", { ...last, updated: at, rev });
					}
					const next = { facts: f.whole(), hand: hand.value };
					await write(next, ctx);
					await keep(thing, next, lane === null ? "Who keeps the whole" : `Who keeps ${lane}`, name(ctx), { rev, by: "person", keys: [...f.patch.keys()] });
					return null;
				}),
				undo: ({ rev }, ctx) => inTurn(thing, async () => {
					const found = await history.before(folder(thing), rev);
					if (found === undefined) return refused(new Refused([`change ${rev} is not whole in the history, so it cannot be taken back; tell an agent what should be different`]));
					let out: Outcome;
					try {
						out = undone(facts.value, hand.value, rev, found.keys, found.facts, name(ctx), now());
					} catch (error) {
						return refused(error);
					}
					const next = { facts: out.facts.whole(), hand: out.hand.whole() };
					await write(next, ctx);
					await keep(thing, next, `Took change ${rev} back`, name(ctx), { rev: out.rev, by: "person", keys: out.keys });
					return { rev: out.rev, changed: [...out.keys] };
				}),
				bring: ({ facts: theirs, hand: said }, ctx) => inTurn(thing, async () => {
					if (caller.kind !== "person" && !placed().chief) throw forbidden("grounds: only the chief brings one in; tell it");
					if (real()) return refused(new Refused(["real things stand here already"]));
					const base = cleared(facts.value, hand.value);
					let out: Outcome;
					try {
						out = brought({ meta: { ...meta(base.facts), rev: meta(facts.value).rev } }, base.hand, theirs, said, now());
					} catch (error) {
						return refused(error);
					}
					const next = { facts: out.facts.whole(), hand: out.hand.whole() };
					await write(next, ctx);
					await keep(thing, next, "Brought in whole", caller.kind === "person" ? name(ctx) : "Chief", { rev: out.rev, by: caller.kind === "person" ? "person" : "agent", keys: out.keys });
					return { rev: out.rev, changed: [`${out.keys.length} records`] };
				}),
				start: ({ kind }, ctx) => inTurn(thing, async () => {
					const last = meta(facts.value);
					if (real()) return refused(new Refused([kind === "sample" ? "real things stand here already" : "this is no example: nothing is cleared"]));
					if (kind === "clear" && !last.sample) return null;
					const base = cleared(facts.value, hand.value), when = now(), all: By = { chief: true, lanes: [] };
					let next: Both = { ...base, facts: { meta: { ...meta(base.facts), rev: last.rev + 1, updated: when.at } } };
					if (kind === "sample") {
						try {
							const sample = sampleAt(when.day);
							let out = changed(base.facts, base.hand, { ...sample.change, import: true }, all, when);
							next = { facts: out.facts.whole(), hand: out.hand.whole() };
							for (const { lane, doing, entries } of sample.publish) {
								out = published(next.facts, next.hand, lane, doing, entries, undefined, all, when);
								next = { facts: out.facts.whole(), hand: out.hand.whole() };
							}
						} catch (error) {
							return refused(error);
						}
						next = { ...next, facts: { ...next.facts, meta: { ...meta(next.facts), rev: last.rev + 1, sample: true } } };
					}
					await write(next, ctx);
					await keep(thing, next, kind === "sample" ? "An invented example" : "The example is gone", name(ctx), { rev: last.rev + 1, by: "person", keys: [] });
					return null;
				}),
				past: async ({ item }) => {
					const PARTS = ["title", "purpose", "next", "state", "due", "doubt", "area"] as const;
					const all = await history.each(folder(thing), `item:${item}`, (one) => one[`item:${item}`] as Item | undefined);
					return all.flatMap((one, n) => {
						const old = all[n - 1]?.value;
						if (old === undefined) return [];
						const was = Object.fromEntries(PARTS.filter((part) => (old[part] ?? "") !== (one.value?.[part] ?? "")).map((part) => [part, old[part] ?? ""]));
						return Object.keys(was).length === 0 ? [] : [[new Date(one.at).toISOString(), one.message, was]];
					}).reverse();
				},
				look: async (asked) => look(facts.value, hand.value, asked, placed()),
				change: async (given, ctx) => {
					const by = placed();
					return change(given.why, by, (on) => changed(on.facts, on.hand, given, by, now()), ctx);
				},
				publish: async ({ lane, doing, entries, taken }, ctx) => {
					const by = placed();
					return change(doing ?? `What ${lane} has for the person`, by, (on) => published(on.facts, on.hand, lane, doing, entries, taken, by, now()), ctx);
				},
				forget: ({ ids }, ctx) => inTurn(thing, async () => {
					const by = placed();
					if (!by.chief) throw forbidden("grounds: only the chief erases; tell it");
					// Every version first: a stop after it leaves the words here, to be erased again.
					await history.erase(folder(thing), ids);
					const left = without(facts.value, hand.value, ids), last = meta(facts.value), rev = last.rev + 1, at = now().at;
					const log = 1 + Math.max(0, ...new Step(left.facts).of("log").map(([id]) => Number(id)));
					const next = {
						facts: { ...left.facts, meta: { ...last, rev, updated: at }, [ERASED]: rev, ...(left.erased === 0 ? {} : { [`log:${log}`]: { at, target: "forgotten", change: GONE, why: "", rev } }) },
						hand: { ...left.hand, [ERASED]: rev },
					};
					await write(next, ctx);
					await keep(thing, next, GONE, "Chief", { rev, by: "agent", keys: [], session: by.session });
					return { rev, mentions: mentions(left.facts, left.hand, left.names) };
				}),
			};
		},
	});

	host.serve(AllGrounds, (_params, _principal, _admitted, self) => {
		const store = self.get(GroundsStore, {});
		const rows = self.liveQuery(store.cards.all, {}, { first: 100 });
		return { all: self.derive([rows], ([now]) => [...now.rows]) };
	}, { admit: admitOwner });
});

/** Keeps the words before they go anywhere. Answers what is wrong with them. */
function keepWords(what: Sending, f: Step, h: Step, at: string, by: string): string | undefined {
	if (what.kind === "dump") {
		if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(what.id)) return "an id is lower-case letters, digits and -";
		// The same words that reached nobody before are these.
		for (const [id, one] of h.of<Poured>("sent")) if (id !== what.id && one.sent === undefined && one.text === what.words) h.set(`sent:${id}`, undefined);
		// Sent again: the first words keep their time.
		if (h.get<{ text: string }>(`sent:${what.id}`)?.text !== what.words) h.set(`sent:${what.id}`, { at, by, text: what.words });
	} else if (what.kind === "answer") {
		if (!f.has(`entry:${what.entry}`)) return "that is no longer asked";
		if (what.option === undefined && (what.words ?? "").trim() === "") return "say or choose something";
		// The same again, a retry whose answer was lost: it stands, and so does what became of it.
		const old = h.get<Said>(`said:${what.entry}`);
		if (old?.sent !== undefined && old.option === what.option && (old.words ?? "") === (what.words ?? "")) return undefined;
		h.set(`said:${what.entry}`, { at, by, ...(what.option === undefined ? {} : { option: what.option }), ...(what.words === undefined || what.words === "" ? {} : { words: what.words }) });
		h.set(`taken:${what.entry}`, undefined);
	} else if (what.kind === "notes") {
		for (const key of what.keys) if (!/^(note|edit|done):/.test(key) || !h.has(key)) return `${key} is not kept here`;
	} else if (what.kind === "withdraw") {
		if (!h.has(`note:${what.note}`)) return "that note is gone already";
	} else if (!f.has(`item:${what.item}`)) return "that plant is gone";
	return undefined;
}

function putProblem(key: string, value: unknown): string | undefined {
	const kind = key.slice(0, key.indexOf(":"));
	if (!(PAGE_BARE as readonly string[]).includes(key) && !((PAGE_KEYS as readonly string[]).includes(kind) && key.length > kind.length + 1)) return `${key}: the page does not write that`;
	if (key.length > 200) return `${key.slice(0, 40)}…: too long a key`;
	if (value === null) return undefined;
	if (JSON.stringify(value).length > VALUE_MOST) return `${key}: too long`;
	if (kind === "done" && (typeof (value as Done).at !== "string" || (value as Done).sent !== undefined)) return `${key}: { at }, and back to take back what was sent`;
	if ((kind === "note" || kind === "edit") && typeof (value as { text?: unknown }).text !== "string") return `${key}: needs its text`;
	if (kind === "note" && typeof (value as Note).title !== "string") return `${key}: needs its title`;
	return undefined;
}

function card(grounds: GroundsId | string, workspace: string, { facts, hand }: Both): GroundsCard {
	const h = new Step(hand);
	const asks = new Step(facts).of<Entry>("entry").filter(([id, entry]) => isOpen(entry, h.get(`said:${id}`)))
		.map(([id, { title, by, from, stalls }]) => ({ id, title, by: by ?? null, from: from ?? null, stalls: stalls ?? null, starts: starts(new Step(facts).get<Entry>(`entry:${id}`)!, h.get(`said:${id}`)) }))
		.sort((a, b) => ((a.by ?? "9999") < (b.by ?? "9999") ? -1 : 1));
	return { grounds, workspace, title: meta(facts).title, sample: meta(facts).sample === true, chief: meta(facts).chief, asks };
}
