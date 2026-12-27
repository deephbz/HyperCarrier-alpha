// A person's notes and changes as one message of theirs to the session's main agent: several notes, one wake.
import { randomUUID } from "node:crypto";
import { type Ctx, forbidden, type Host, type PiRoamPrincipal, type SessionId, until } from "@earendil-works/pi-roam/v1";
import { callerKey, SessionAccess } from "@earendil-works/pi-roam/v1/server";
import { SessionControl } from "@earendil-works/pi-roam/v1/sessions";
import { type GardenId, type GardenState, type NoteRow, type SentData, SentEntry } from "./contract.ts";
import { placed } from "./core/model.ts";

const escaped = (text: string) => text.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

type Sending = {
	readonly host: Pick<Host<PiRoamPrincipal>, "root">;
	readonly session: SessionId;
	readonly garden: GardenId;
	readonly state: GardenState;
	readonly drafts: readonly NoteRow[];
	readonly changes: readonly string[];
	readonly requestId: string;
};

export async function sendNotes({ host, session, garden, state, drafts, changes, requestId }: Sending, ctx: Ctx<PiRoamPrincipal>): Promise<void> {
	const { principal } = ctx;
	if (principal?.kind !== "person") throw forbidden("garden: only a person sends notes");
	const access = await ctx.get(SessionAccess, { session, callerKey: callerKey(principal) });
	try {
		const may = await until(access.answer, (now) => now !== undefined, ctx);
		if (may?.ticks.includes("send") !== true) throw forbidden("garden: you may not send to this session's agent");
		const titles = new Map(placed(state.garden).map(({ part, number }) => [part.id, `${number} ${part.title}`]));
		const name = (part: string | null) => (part === null ? state.garden.title : (titles.get(part) ?? part));
		const text = [
			`<garden-notes garden="${garden}">`,
			...changes.map((change) => `<changed>${escaped(change)}</changed>`),
			...drafts.map((note) => `<note id="${note.id}"${note.part === null ? "" : ` part="${escaped(note.part)}"`} title="${escaped(name(note.part))}">${note.quote === "" ? "" : `\n<quote>${escaped(note.quote)}</quote>`}\n${escaped(note.text)}\n</note>`),
			"</garden-notes>",
		].join("\n");
		const data: SentData = { garden, notes: drafts.map((note) => ({ part: name(note.part), quote: note.quote, text: note.text })), changes: [...changes] };
		await host.root(
			async (root) => (await root.get(SessionControl, { session })).send({
				text, author: { kind: "person", person: principal.person, name: principal.name }, entry: { kind: SentEntry.kind, data },
				requestId: `${garden}:${requestId || randomUUID()}`, whenBusy: "followUp",
			}, root),
			ctx,
		);
	} finally {
		access.release();
	}
}
