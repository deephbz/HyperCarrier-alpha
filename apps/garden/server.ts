// The garden on the server. Git holds the history; the thing's value is what the page shows of it, written after the
// commit. One garden changes one step at a time. A stop between the two is made good at the next change: git counts.
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { type Context, contribute, type Ctx, defineFacet, type FollowAttachment, type FollowObserver, forbidden, invalid, type PiRoamPrincipal, sessionOf, type Static, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { admitOwner, ServerRuntime, thingServer } from "@earendil-works/pi-roam/v1/server";
import { type GardenCard, type GardenId, GardenKind, GardenState, type NoteRow, type Tended, type Touch } from "./contract.ts";
import { type Garden, placed, summary } from "./core/model.ts";
import * as repo from "./core/repo.ts";
import { run } from "./core/run.ts";
import { GardenError } from "./core/source.ts";
import { type Grown, tended, touched } from "./core/tend.ts";
import { AllGardens } from "./all.ts";
import { gardenPlugin } from "./plugin.ts";
import { dropCard, watchCards, writeCard } from "./cards.ts";
import { sendNotes } from "./sends.ts";

const LOG = 200;
const EDITING_MS = 90_000;
const EMPTY: GardenState = { n: 0, garden: { title: "", now: null, body: [] }, log: [], notes: [], editing: null, kept: [], told: 0, path: "", folder: "" };
const Value = gardenPlugin.thingValue(GardenKind, "state", { version: 1, schema: GardenState as never, empty: EMPTY as never });

/** The changes of one garden, one after another. */
const turns = new Map<string, Promise<unknown>>();
function inTurn<T>(garden: string, work: () => Promise<T>): Promise<T> {
	const next = (turns.get(garden) ?? Promise.resolve()).catch(() => {}).then(work);
	turns.set(garden, next);
	void next.catch(() => {}).finally(() => turns.get(garden) === next && turns.delete(garden));
	return next;
}

/** What the code's check says goes to the agent, or the person, as it is. */
const refused = (error: unknown): never => {
	throw error instanceof GardenError ? invalid("args", `garden: ${error.message}`) : error;
};

/** The facts as the agent gave them, JSON text. */
const parsed = (data: string | undefined): unknown => {
	if (data === undefined) return undefined;
	try {
		return JSON.parse(data);
	} catch (error) {
		throw invalid("args", `garden: data is not JSON: ${(error as Error).message}`);
	}
};

const slug = (title: string) => title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "garden";

const row = (n: number, { sha, at, by, message, turn, changed, overrode, resolves }: repo.Commit, who: string): GardenState["log"][number] => ({
	n, code: sha, at, by, who, message, turn: turn ?? null,
	changed: changed.map(({ id, touch, what }) => ({ id, touch, what: [...what] })), overrode: [...(overrode ?? [])], resolves: [...(resolves ?? [])],
});

export default defineFacet((host) => {
	let runtime: { readonly value: ServerRuntime } | undefined;
	contribute(host, gardenPlugin.id("folder"), (self) => {
		runtime = self.registry(ServerRuntime);
	});
	const root = () => join(runtime!.value.dataDir, "gardens");

	thingServer(host, GardenKind, {
		values: [Value],
		making: async ({ thing, workspace, input, by }, ctx) => {
			if (by.kind !== "agent" || by.session !== (workspace as string)) throw forbidden("garden: a session's agent makes its garden in its own session");
			const { source, garden, changed } = await tended(null, { source: input.source, data: parsed(input.data) }).catch(refused);
			const folder = `${slug(garden.title)}-${thing.slice(-8).toLowerCase()}`;
			const dir = join(root(), folder);
			await repo.create(dir);
			if (input.data !== undefined) await repo.writeData(dir, parsed(input.data));
			const made = await repo.commit(dir, source, garden, input.message, "Gardener", { by: "gardener", ...(input.turn ? { turn: input.turn } : {}), changed, kept: [] });
			const state: GardenState = { ...EMPTY, n: 1, garden, folder, path: dir, log: [row(1, made, "Gardener")] };
			await Value.start(thing, state as never, ctx);
			await writeCard(root(), card(thing, workspace, state));
		},
		// Its history stays on the disk: a person may still want it.
		deleted: async (thing) => dropCard(root(), thing),
		implement: ({ thing, workspace, caller, self }) => {
			const value = Value.at(self, thing);
			const now = () => value.value.value as unknown as GardenState;
			const dir = () => join(root(), now().folder);
			const update = (change: (state: GardenState) => GardenState, ctx: Ctx<PiRoamPrincipal>) => value.update(((state: GardenState) => change(state)) as never, ctx);
			const grown = async (): Promise<Grown> => ({ source: await repo.sourceNow(dir()), garden: now().garden, kept: now().kept, data: await repo.dataAt(dir()) });
			const person = () => {
				if (caller.kind !== "person") throw forbidden("garden: a person's");
				return caller;
			};
			const nameOf = (ctx: Ctx<PiRoamPrincipal>) => (ctx.principal?.kind === "person" ? ctx.principal.name : "Someone");
			const keep = async (next: Grown, message: string, who: string, note: repo.Note, ctx: Ctx<PiRoamPrincipal>, also: (state: GardenState) => Partial<GardenState> = () => ({}), fresh = false) => {
				if (fresh) await repo.writeData(dir(), next.data);
				const made = await repo.commit(dir(), next.source, next.garden, message, who, note).catch(async (error: unknown) => {
					await repo.restore(dir());
					throw error;
				});
				const n = now().n + 1;
				await update((state) => ({ ...state, n, garden: next.garden, kept: [...next.kept], log: [row(n, made, who), ...state.log].slice(0, LOG), ...also(state) }), ctx);
				await writeCard(root(), card(thing, workspace, { ...now(), n, garden: next.garden }));
				return n;
			};
			return {
				now: () => value.value as never,
				readSource: async (_args, ctx) => {
					const said = pending(now());
					const answer = { n: now().n, source: await repo.sourceNow(dir()), ...said };
					await update((state) => ({ ...state, told: state.n }), ctx);
					return answer;
				},
				tendIt: ({ message, turn, resolves = [], data, ...tending }, ctx) =>
					inTurn(thing, async () => {
						if (caller.kind !== "agent" || caller.session !== (workspace as string)) throw forbidden("garden: only its own session's agent tends it");
						const { editing, notes } = now();
						const busy = editing !== null && editing.until > Date.now() ? editing.part : null;
						for (const id of resolves) if (!notes.some((note) => note.id === id && note.state === "sent")) throw invalid("args", `garden: no open note ${id}`);
						const next = await tended(await grown(), { ...tending, data: parsed(data) } as never, busy).catch(refused);
						const said = pending(now());
						const overrode = (tending.overrides ?? []).filter((one) => next.overrode.includes(one.part));
						const n = await keep(next, message, "Gardener", { by: "gardener", ...(turn ? { turn } : {}), changed: next.changed, kept: next.kept, overrode, resolves }, ctx, (state) => ({
							told: state.n + 1,
							notes: state.notes.map((note) => (resolves.includes(note.id) ? { ...note, state: "done", n: state.n + 1 } : note)),
						}), data !== undefined);
						return { n, changed: next.changed.map((one) => ({ ...one, what: [...one.what] })), person: said.person, notes: said.notes.filter((note) => !resolves.includes(note.id)) } satisfies Tended;
					}),
				touch: ({ touch }, ctx) =>
					inTurn(thing, async () => {
						person();
						const next = await touched(await grown(), touch as never).catch(refused);
						const title = placed(next.garden).find(({ part }) => part.id === touch.id)?.part.title ?? touch.id;
						await keep(next, `${did(touch)}: ${title}`.slice(0, 200), nameOf(ctx), { by: "person", changed: next.changed, kept: next.kept }, ctx, () => ({ editing: null }));
						return null;
					}),
				edit: async ({ part }, ctx) => {
					person();
					await update((state) => ({ ...state, editing: part === null ? null : { part, until: Date.now() + EDITING_MS } }), ctx);
					return null;
				},
				note: async ({ part, quote, text }, ctx) => {
					person();
					const note: NoteRow = { id: `n${randomUUID().slice(0, 8)}`, part, quote, text, at: Date.now(), state: "draft", n: null };
					await update((state) => ({ ...state, notes: [...state.notes, note] }), ctx);
					return null;
				},
				dropNote: async ({ id }, ctx) => {
					person();
					await update((state) => ({ ...state, notes: state.notes.filter((note) => note.id !== id) }), ctx);
					return null;
				},
				send: ({ requestId }, ctx) =>
					inTurn(thing, async () => {
						const state = now();
						const drafts = state.notes.filter((note) => note.state === "draft");
						const { person: changes } = pending(state);
						if (drafts.length === 0 && changes.length === 0) throw invalid("args", "garden: nothing to send");
						await sendNotes({ host: runtime!.value.host, session: sessionOf(workspace), garden: thing, state, drafts, changes, requestId }, ctx);
						const sent = new Set(drafts.map((note) => note.id));
						await update((later) => ({ ...later, told: Math.max(later.told, state.n), notes: later.notes.map((note) => (sent.has(note.id) ? { ...note, state: "sent" } : note)) }), ctx);
						return null;
					}),
				version: async ({ n }) => {
					const commit = now().log.find((one) => one.n === n);
					if (commit === undefined) throw invalid("args", "garden: that version is not in reach");
					return { garden: await run(await repo.sourceAt(dir(), commit.code), await repo.dataAt(dir(), commit.code)) };
				},
			};
		},
	});

	host.serve(
		AllGardens,
		(_params, _principal, _admitted, self) => {
			const start = self.writable(null);
			const all = self.follow(start, async (_start: null, observer: FollowObserver<GardenCard[]>, context: Context): Promise<FollowAttachment<GardenCard[]>> => {
				const { now, stop } = await watchCards(root(), (value) => observer.advance({ kind: "value", value, ops: [["r", value]], retired: false }, context));
				return { value: now, detach: stop };
			});
			return { all };
		},
		{ admit: admitOwner },
	);
});

/** What the gardener was not told yet: the person's changes in words, and their open notes. */
function pending(state: GardenState): Pick<Tended, "person" | "notes"> {
	const titles = new Map(placed(state.garden).map(({ part, number }) => [part.id, `${number} ${part.title} (${part.id})`]));
	return {
		person: state.log.filter((one) => one.by === "person" && one.n > state.told).reverse()
			.map((one) => `${one.message.split(":")[0]} on ${one.changed.map(({ id }) => titles.get(id) ?? id).join(", ") || "it"}${detail(state, one.changed.map(({ id }) => id))}`.slice(0, 1_000)),
		notes: state.notes.filter((note) => note.state === "sent").map(({ id, part, quote, text }) => ({ id, part, quote, text })),
	};
}

const did = (touch: Static<typeof Touch>): string =>
	"state" in touch ? `Marked ${touch.state}` : "answer" in touch ? "Answered" : "pick" in touch ? (touch.pick === null ? "Took back the pick" : "Picked") : "title" in touch ? "Renamed" : "Edited";

/** What was picked or answered; the rest the message says. */
function detail(state: GardenState, ids: readonly string[]): string {
	const part = placed(state.garden).find((one) => one.part.id === ids[0])?.part;
	if (part?.kind === "choice") return part.pick === null ? "" : `: ${part.pick}`;
	return part?.kind === "ask" && part.answer !== null ? `: ${part.answer}` : "";
}

function card(garden: GardenId, workspace: WorkspaceId, state: GardenState): GardenCard {
	const { asks, ...rest } = summary(state.garden as Garden);
	return { garden, session: workspace, ...rest, asks: asks.map((ask) => ({ ...ask })), at: Date.now(), last: state.log[0]?.message ?? "" };
}
