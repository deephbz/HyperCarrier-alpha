// The person's words on their way to the sessions they concern, as messages of theirs. A Keeper gets what belongs to its
// Field, the chief the rest, and also what a Keeper's session could not take.
import { type Ctx, forbidden, type Host, invalid, type PiRoamPrincipal, reportError, type SessionId, until, withAbortSignal } from "@earendil-works/pi-roam/v1";
import { callerKey, SessionAccess } from "@earendil-works/pi-roam/v1/server";
import { SessionControl } from "@earendil-works/pi-roam/v1/sessions";
import { type Done, type Edit, type Entry, type GroundsId, type Item, type Lane, type Note, type SentData, SentEntry, type Sending } from "./contract.ts";
import { meta } from "./core/change.ts";
import { type Records, Step } from "./core/step.ts";

/** Reaching a session includes starting its worker. */
const SEND_MS = 60_000;
export type Piece = { readonly to: string | null; readonly text: string; readonly line: SentData["lines"][number]; /** The key of the hand it is kept under. */ readonly key?: string };

const escaped = (text: string) => text.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
const tag = (name: string, attributes: Record<string, string | undefined>, body = "") =>
	`<${name}${Object.entries(attributes).map(([key, value]) => (value === undefined || value === "" ? "" : ` ${key}="${escaped(value)}"`)).join("")}>${escaped(body)}</${name}>`;

/** What `what` says, in pieces, each with the session it is for. Reads the hand as it is once the words are kept. */
export function pieces(facts: Records, hand: Records, what: Sending): Piece[] {
	const f = new Step(facts), h = new Step(hand);
	const lanes = f.of<Lane>("lane").filter(([, lane]) => lane.lead !== null), entries = f.of<Entry>("entry");
	const { chief } = meta(facts);
	/** Of a Field with several Keepers, the one that wrote about the plant, else the first. */
	const plant = (id: string | null) => {
		const area = id === null ? undefined : id.startsWith("f:") ? id.slice(2) : f.get<Item>(`item:${id}`)?.area;
		const near = lanes.filter(([, lane]) => lane.area === area);
		return (near.find(([lane]) => entries.some(([, entry]) => entry.lane === lane && [entry.item ?? []].flat().includes(id ?? ""))) ?? near[0])?.[1].lead ?? chief;
	};
	const titled = (id: string) => f.get<Item>(`item:${id}`)?.title ?? id;
	switch (what.kind) {
		case "dump": {
			const { area, item } = what.viewing ?? {};
			return [{ to: chief, key: `sent:${what.id}`, text: tag("poured-in", { id: what.id, looking_at: item ?? area }, what.words), line: { title: "", text: what.words } }];
		}
		case "answer": {
			const entry = f.get<Entry>(`entry:${what.entry}`)!;
			const said = [what.option, what.words].filter((one) => one !== undefined && one !== "").join(". ");
			return [{ to: f.get<Lane>(`lane:${entry.lane}`)?.lead ?? chief, key: `said:${what.entry}`, text: tag("answer", { entry: what.entry, kind: entry.kind, title: entry.title, option: what.option }, what.words ?? ""), line: { title: entry.title, text: said } }];
		}
		case "notes":
			return what.keys.map((key) => {
				const id = key.slice(key.indexOf(":") + 1);
				if (key.startsWith("note:")) {
					const note = h.get<Note>(key)!;
					return { to: plant(note.plant), key, text: tag("note", { id, plant: note.plant ?? undefined, title: note.title, quote: note.quote }, note.text), line: { title: note.title, text: note.text, ...(note.quote === undefined ? {} : { quote: note.quote }) } };
				}
				if (key.startsWith("edit:")) {
					const edit = h.get<Edit>(key)!, [item, part] = id.split("|") as [string, string];
					return { to: plant(item), key, text: tag("changed", { id, plant: item, title: edit.title ?? titled(item), field: part, was: edit.was }, edit.text), line: { title: edit.title ?? titled(item), text: edit.text, quote: edit.was } };
				}
				const back = h.get<Done>(key)?.back === true;
				return { to: plant(id), key, text: tag(back ? "not-finished-after-all" : "finished", { plant: id, title: titled(id) }), line: { title: titled(id), text: back ? "Not done after all" : "Done" } };
			});
		case "withdraw": {
			const note = h.get<Note>(`note:${what.note}`)!;
			return [{ to: plant(note.plant), text: tag("withdrawn-note", { id: what.note, title: note.title }, note.text), line: { title: note.title, text: "Withdrawn", quote: note.text } }];
		}
		case "open":
			return [{ to: plant(what.item), text: tag("open-source", { plant: what.item, title: titled(what.item) }, what.ref), line: { title: titled(what.item), text: what.ref } }];
	}
}

type Way = { readonly host: Pick<Host<PiRoamPrincipal>, "root">; readonly grounds: GroundsId; readonly chief: string | null; readonly requestId: string };

/** Hands the pieces over, one message to each session. Answers who got what; throws when nobody got anything. */
export async function deliver({ host, grounds, chief, requestId }: Way, all: readonly Piece[], ctx: Ctx<PiRoamPrincipal>): Promise<{ readonly to: SessionId; readonly keys: readonly string[] }[]> {
	const { principal } = ctx;
	if (principal?.kind !== "person") throw forbidden("grounds: only a person sends");
	const reach = async (session: string, some: readonly Piece[]) => {
		const access = await ctx.get(SessionAccess, { session: session as SessionId, callerKey: callerKey(principal) });
		try {
			const may = await until(access.answer, (now) => now !== undefined, withAbortSignal(AbortSignal.timeout(SEND_MS), ctx));
			if (may?.ticks.includes("send") !== true) throw forbidden("grounds: you may not send to that session");
			const data: SentData = { grounds, lines: some.map((piece) => piece.line) };
			await host.root(async (root) => (await root.get(SessionControl, { session: session as SessionId })).send({
				text: [`<grounds-sent grounds="${grounds}">`, ...some.map((piece) => piece.text), "</grounds-sent>"].join("\n"),
				author: { kind: "person", person: principal.person, name: principal.name }, entry: { kind: SentEntry.kind, data },
				requestId: `${grounds}:${requestId}`, whenBusy: "followUp",
			}, root), withAbortSignal(AbortSignal.timeout(SEND_MS), ctx));
		} finally {
			access.release();
		}
		return { to: session as SessionId, keys: some.flatMap((piece) => piece.key ?? []) };
	};
	const groups = new Map<string, Piece[]>();
	const stray: Piece[] = [];
	const add = (to: string, some: readonly Piece[]) => groups.set(to, [...(groups.get(to) ?? []), ...some]);
	for (const piece of all) if (piece.to === null) stray.push(piece); else add(piece.to, [piece]);
	const got: { to: SessionId; keys: string[] }[] = [];
	const forChief = groups.get(chief ?? "") ?? [];
	groups.delete(chief ?? "");
	await Promise.all([...groups].map(async ([to, some]) => {
		// A Keeper that cannot be reached: the chief takes it.
		await reach(to, some).then((one) => got.push(one), (error: unknown) => {
			reportError("grounds: a Keeper could not be reached", error, ctx);
			forChief.push(...some);
		});
	}));
	if (forChief.length > 0 && chief !== null)
		await reach(chief, forChief).then((one) => got.push(one), (error: unknown) => reportError("grounds: the chief could not be reached", error, ctx));
	if (got.length === 0) throw invalid("args", chief === null ? "grounds: no session keeps this Grounds yet; choose one. Your words are kept." : "grounds: the session that keeps this Grounds cannot be reached now. Your words are kept; send again.");
	return got;
}
