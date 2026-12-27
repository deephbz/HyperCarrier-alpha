// The garden on a session's worker: `make` and `read` behind code mode; and, while the session has a garden, one direct
// tool that tends it and the few lines that say when. Only the main agent tends; subagents report to it.
import { agentTool, type Context, type Ctx, defineFacet, invalid, obj, opt, type PiRoamPrincipal, str, sessionOf, withTicks, Workspace } from "@earendil-works/pi-roam/v1";
import { conversationKey, inputAuthor } from "@earendil-works/pi-roam/v1/harness";
import { chord, type ToolExecutionApi } from "@earendil-works/pi-roam/v1/worker";
import { answered, defineTool, getThingWith, inEffectAt, makeAsAgents, type SessionObjects, thingHarness, thingTools } from "@earendil-works/pi-roam/v1/worker/harness";
import { type GardenId, GardenKind, ReadAnswer, Source, TendedEntry, TendFields } from "./contract.ts";
import { type Garden, placed } from "./core/model.ts";
import { PARTS, TENDING } from "./guide.ts";

const OPEN = agentTool(Workspace.name, "open");
const READ = agentTool(GardenKind.name, "read");
const TEND = "tend_garden";

export default defineFacet((_host, self) => {
	thingTools(self, GardenKind, {
		description: "Garden: this session's one evergreen page for a person (topics, steps, choices, findings, questions), kept as code in git and tended as you work.",
		instructions: `${PARTS}\n${TENDING}\nOne garden per session: make it once, then show it with ${OPEN}({ thing: garden }). From then on the tool ${TEND} changes it.`,
		tools: ({ here }) => [make(here), read(here)],
	});
	thingHarness(self, GardenKind, (things, { here }) => {
		// Its own garden, not one that comes down from a place above.
		const own = things.filter(({ ref }) => withTicks(ref, "tend") !== undefined);
		if (own.length === 0) return {};
		const garden = own[0]!.thing as GardenId;
		return {
			tools: [tend(here, garden)],
			prompt: [{ key: "garden", render: () => `This session has a garden (${garden}). Read its code once with ${READ}({}) in a script before the first change after a compaction; change it with ${TEND}.\n${PARTS}\n${TENDING}` }],
		};
	});
});

const File = str({ min: 1, max: 1_000 });
const { data: _data, ...fields } = TendFields;

/** A text file where the session's own tools run. */
async function fileOf(api: ToolExecutionApi, path: string, context: Context): Promise<string> {
	if (api.env === undefined) throw invalid("args", "garden: this session has no machine to read a file on; give the source itself");
	const read = await api.env.readTextFile(path, context);
	if (!read.ok) throw invalid("args", `garden: cannot read ${path}`);
	return read.value;
}

/** The turn this call belongs to: the newest input before it. */
async function turnOf(here: SessionObjects["here"], api: ToolExecutionApi, context: Context) {
	const entry = await api.commit(async (tx) => {
		const page = await tx.scanEntries({ conversationId: api.conversationId, order: "descending" }, 200);
		return page.items.find((one) => inputAuthor(one) !== undefined);
	}, context);
	return entry === undefined ? undefined : { session: sessionOf(here.info.value.workspace) as string, conversation: conversationKey(entry.conversationId) as string, entry: entry.id as number };
}

/** The line in the transcript: people see where the garden changed, the model has it in the tool's answer. */
async function mark(api: ToolExecutionApi, garden: GardenId, n: number, message: string, parts: readonly { id: string; touch: string }[], now: Garden, context: Context) {
	const at = new Map(placed(now).map(({ part, number }) => [part.id, { number, title: part.title }]));
	const data = { garden: garden as string, n, message, parts: parts.map(({ id, touch }) => ({ id, touch, number: at.get(id)?.number ?? "", title: at.get(id)?.title ?? id })) };
	await api.commit((tx) => tx.appendEntry(TendedEntry, api.conversationId, { data }), context);
}

const stateOf = async (garden: GardenId, ctx: Ctx<PiRoamPrincipal>) => {
	const ref = await getThingWith(GardenKind, garden, "read", ctx);
	return ref.now.value as unknown as { garden: Garden };
};

function make(here: SessionObjects["here"]) {
	return defineTool({
		name: "make",
		scope: "main",
		description: `Makes this session's garden from its whole code: \`source\`, or \`file\`, a path to it on this machine. \`data_file\`: a JSON file its code reads as \`data\`. \`message\`: what it holds, one line. Answers \`{ garden }\`. Then show it: ${OPEN}({ thing: garden }).`,
		parameters: obj({ source: opt(Source), file: opt(File), data_file: opt(File), message: TendFields.message }),
		structuredOutputSchema: obj({ garden: str() }),
		execute: async ({ source: given, file, data_file, message }, api, context) => {
			const source = given ?? (file === undefined ? undefined : await fileOf(api, file, context));
			if (source === undefined) throw invalid("args", "garden: give source or file");
			const data = data_file === undefined ? undefined : await fileOf(api, data_file, context);
			const turn = await turnOf(here, api, context);
			const garden = await chord(async (ctx) => {
				const there = await inEffectAt(here, undefined, GardenKind, ctx);
				if (there !== undefined) throw invalid("args", `garden: this session has a garden already; change it with ${TEND}`);
				const title = /<Garden[^>]*\btitle="([^"]{1,120})"/.exec(source)?.[1] ?? "Garden";
				return makeAsAgents(here, undefined, GardenKind, { name: title, input: { source, message, ...(data === undefined ? {} : { data }), ...(turn === undefined ? {} : { turn }) } }, ctx);
			}, context);
			const { garden: now } = await chord((ctx) => stateOf(garden, ctx), context);
			await mark(api, garden, 1, message, placed(now).filter(({ depth }) => depth === 0).map(({ part }) => ({ id: part.id, touch: "new" })), now, context);
			return answered({ garden: garden as string });
		},
	});
}

function read(here: SessionObjects["here"]) {
	return defineTool({
		name: "read",
		description: "The garden's code as it stands, what the person changed since you last looked, and their open notes. Answers `{ n, source, person, notes }`.",
		parameters: obj({}),
		structuredOutputSchema: ReadAnswer,
		execute: async (_args, _api, context) =>
			answered(await chord(async (ctx) => {
				const garden = await inEffectAt(here, undefined, GardenKind, ctx);
				const read = garden === undefined ? undefined : withTicks(garden, "tend");
				if (read === undefined) throw invalid("args", "garden: this session has none; make one");
				return read.readSource({}, ctx);
			}, context)),
	});
}

function tend(here: SessionObjects["here"], garden: GardenId) {
	return defineTool({
		name: TEND,
		direct: true,
		scope: "main",
		description:
			"Changes this session's garden: one commit. `edits` are exact replacements in its code, in order, each `old` there exactly once; `source` replaces it whole. `data_file` is a JSON file on this machine whose facts the code reads as `data`; with new facts alone, leave edits and source out. " +
			"Refused, with why, when it does not run, drops or moves parts you did not name, or touches the person's own words or the part they are editing. " +
			"Answers what changed, what the person changed meanwhile, and their open notes.",
		parameters: obj({ ...fields, data_file: opt(File) }),
		execute: async ({ data_file, ...args }, api, context) => {
			const data = data_file === undefined ? undefined : await fileOf(api, data_file, context);
			const turn = await turnOf(here, api, context);
			const answer = await chord(async (ctx) => (await getThingWith(GardenKind, garden, "tend", ctx)).tendIt({ ...args, ...(data === undefined ? {} : { data }), ...(turn === undefined ? {} : { turn }) }, ctx), context);
			const { garden: now } = await chord((ctx) => stateOf(garden, ctx), context);
			await mark(api, garden, answer.n, args.message, answer.changed, now, context);
			const { person, notes } = answer;
			return { output: [{ type: "text", text: JSON.stringify({ n: answer.n, changed: answer.changed.map(({ id, touch }) => `${touch} ${id}`), ...(person.length > 0 ? { person } : {}), ...(notes.length > 0 ? { notes } : {}) }) }] };
		},
	});
}
