// Grounds on a session's worker: six tools behind code mode, and a few lines in the prompt of the sessions that keep
// something here. Every other session has the tools' names and no more.
import { agentTool, arr, type Ctx, defineFacet, invalid, type JsonValue, obj, opt, type PiRoamPrincipal, str, unknown, withTicks, Workspace, WorkspaceId } from "@earendil-works/pi-roam/v1";
import { chord } from "@earendil-works/pi-roam/v1/worker";
import { answered, defineTool, inEffectAt, MAKER_NOTE, makeAsAgents, type SessionObjects, thingHarness, thingTools, WORKSPACE_FROM } from "@earendil-works/pi-roam/v1/worker/harness";
import { Change, Changed, GroundsKind, Look, Publish } from "./contract.ts";
import { FIELDS, KEEPING } from "./guide.ts";

const LOOK = agentTool(GroundsKind.name, "look");
const OPEN = agentTool(Workspace.name, "open");
type Here = SessionObjects["here"];

/** The Grounds this session keeps something of, or why there is none. */
async function held(here: Here, ctx: Ctx<PiRoamPrincipal>) {
	const found = await inEffectAt(here, undefined, GroundsKind, ctx);
	const kept = found === undefined ? undefined : withTicks(found, "keep");
	if (kept === undefined) throw invalid("args", "grounds: there is none in reach of this session. The person starts one in the app Grounds and says there which session keeps it");
	return kept;
}

export default defineFacet((_host, self) => {
	thingTools(self, GroundsKind, {
		description: "Grounds: a person's one page of everything they have going. Only sessions the person named may use it.",
		instructions: `${FIELDS}\n${KEEPING}`,
		tools: ({ here }) => [make(here), look(here), change(here), publish(here), bring(here), forget(here)],
	});
	thingHarness(self, GroundsKind, (things) => {
		const mine = things.flatMap(({ ref }) => {
			const post = withTicks(ref, "keep")?.post.value;
			return post !== undefined && (post.chief || post.lanes.length > 0) ? [post] : [];
		})[0];
		if (mine === undefined) return {};
		const part = mine.chief ? "keeps the person's Grounds: the page with everything they have going" : `keeps ${mine.lanes.join(", ")} in the person's Grounds, the page with everything they have going`;
		return { prompt: [{ key: "grounds", render: () => `This session ${part}. Keep it current as you work: ${LOOK}({}) in a script reads it and what the person said; api("hc__grounds__grounds") says how to change it.\n${KEEPING}` }] };
	});
});

function make(here: Here) {
	return defineTool({
		name: "make",
		scope: "main",
		description: `Starts a Grounds this session keeps, in a place (${WORKSPACE_FROM}). Only sessions below that place reach it: made in your own session, no other session can keep a Field. Better: the person starts it in the app Grounds. Answers \`{ grounds }\`; show it with ${OPEN}. ${MAKER_NOTE}`,
		parameters: obj({ workspace: opt(WorkspaceId) }),
		structuredOutputSchema: obj({ grounds: str() }),
		execute: async ({ workspace }, _api, context) =>
			answered(await chord(async (ctx) => {
				if ((await inEffectAt(here, undefined, GroundsKind, ctx)) !== undefined) throw invalid("args", "grounds: there is one in reach already");
				return { grounds: (await makeAsAgents(here, workspace, GroundsKind, { name: "Grounds", input: {} }, ctx)) as string };
			}, context)),
	});
}

function look(here: Here) {
	return defineTool({
		name: "look",
		description: "Reads it. Without anything: the outline (Fields with their plants as [id, title, state, day]), what is open, and `inbox`, the person's words nobody took up. `ids`, `area` or `text`: those plants whole, with their entries and notes. `log`: the newest n changes. A Keeper sees its own Fields.",
		parameters: Look,
		structuredOutputSchema: unknown(),
		execute: async (asked, _api, context) => answered((await chord(async (ctx) => (await held(here, ctx)).look(asked, ctx), context)) as JsonValue),
	});
}

function change(here: Here) {
	return defineTool({
		name: "change",
		description: "Changes facts: all or nothing. See the guide above for each part. Answers `{ rev, changed }`.",
		parameters: Change,
		structuredOutputSchema: Changed,
		execute: async (given, _api, context) => answered(await chord(async (ctx) => (await held(here, ctx)).change(given, ctx), context)),
	});
}

function publish(here: Here) {
	return defineTool({
		name: "publish",
		description: "Everything lane `lane` has before the person now: questions, things to do, and reports. An entry left out is gone, with the answer to it. Answers `{ rev, changed }`.",
		parameters: Publish,
		structuredOutputSchema: Changed,
		execute: async (given, _api, context) => answered(await chord(async (ctx) => (await held(here, ctx)).publish(given, ctx), context)),
	});
}

function bring(here: Here) {
	return defineTool({
		name: "bring",
		scope: "main",
		description: "Brings a whole Grounds kept elsewhere into an empty one: `file`, a JSON file on this machine with `{ facts, hand }`, as a history's grounds.json and hand.json hold them. Every record is checked; nothing is kept when one is wrong.",
		parameters: obj({ file: str({ min: 1, max: 1_000 }) }),
		structuredOutputSchema: Changed,
		execute: async ({ file }, api, context) => {
			if (api.env === undefined) throw invalid("args", "grounds: this session has no machine to read a file on");
			const read = await api.env.readTextFile(file, context);
			if (!read.ok) throw invalid("args", `grounds: cannot read ${file}`);
			let given: { facts?: Record<string, unknown>; hand?: Record<string, unknown> };
			try {
				given = JSON.parse(read.value) as typeof given;
			} catch (error) {
				throw invalid("args", `grounds: ${file} is no JSON: ${(error as Error).message}`);
			}
			return answered(await chord(async (ctx) => (await held(here, ctx)).bring({ facts: given.facts ?? {}, hand: given.hand ?? {} }, ctx), context));
		},
	});
}

function forget(here: Here) {
	return defineTool({
		name: "forget",
		scope: "main",
		description: "Erases plants, rules, sources, dumps, notes, entries (`<lane>/<id>`) or log lines (`log:<n>`) from the page and from every version of its history. Only when the person asked: `words` quotes them. It cannot be taken back. Answers `{ rev, mentions }`: what still names it.",
		parameters: obj({ ids: arr(str({ min: 1, max: 130 }), { min: 1, max: 50 }), words: str({ min: 1, max: 300 }) }),
		structuredOutputSchema: unknown(),
		execute: async (given, _api, context) => answered(await chord(async (ctx) => (await held(here, ctx)).forget(given, ctx), context)),
	});
}
