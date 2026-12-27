// A real worker with native subagents, for the swarm tests. Only the models are scripted: each agent is told apart by
// the `agent:<name>` in its first message, and answers what `play` gives for the last message it got (`said`: all it is shown).
import assert from "node:assert/strict";
import { after, before } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/pi-roam/v1";
import { inputAuthor } from "@earendil-works/pi-roam/v1/harness";
import { testHarness, testServer, TEST_MODEL_PROVIDER, type TestHarness, type TestServer } from "@earendil-works/pi-roam/v1/testing";
import { type ConversationId, fauxAssistantMessage, fauxText, fauxToolCall, ROOT_CONVERSATION_ID, type Tx } from "@earendil-works/pi-roam/v1/worker";

const subagents = fileURLToPath(new URL("../plugins/subagents/", import.meta.resolve("@earendil-works/pi-roam/tsconfig.plugin.json")));
const ampi = fileURLToPath(new URL("../../", import.meta.url));
export const WAKE = "hc.ampi.swarm-wake", WATCH = "hc.ampi.swarm-watch", CLOCK = "hc.ampi.swarm-clock";

export type Step = { run: string } | { fail: string } | string;
export type Play = (agent: string, last: string, said: readonly string[]) => Step | Promise<Step>;
let server: TestServer;
before(async () => { server = await testServer({ plugins: [TEST_MODEL_PROVIDER, ampi] }, ctx); });
after(() => server.close(ctx));

function textOf(content: unknown): string {
	if (typeof content === "string") return content;
	return (content as { type: string; text?: string }[]).flatMap((part) => (part.type === "text" ? [part.text!] : [])).join("");
}

export async function session(play: Play, body: (h: TestHarness) => Promise<void>) {
	const h = await testHarness(server, { plugins: [subagents, ampi], settings: "agent thing" }, ctx);
	try {
		h.respond(Array.from({ length: 400 }, () => async (request: { messages: readonly { role: string; content: unknown }[] }) => {
			const said = request.messages.filter(({ role }) => role !== "system").map(({ content }) => textOf(content));
			const agent = /agent:([\w/-]+)/.exec(said[0])?.[1] ?? "main";
			const step = await play(agent, said.at(-1)!, said);
			if (typeof step === "object" && "fail" in step) return fauxAssistantMessage([], { stopReason: "error", errorMessage: step.fail });
			return typeof step === "string"
				? fauxAssistantMessage([fauxText(step)])
				: fauxAssistantMessage([fauxToolCall("codemode", { code: step.run })], { stopReason: "toolUse" });
		}));
		await body(h);
		assert.deepEqual(h.errors, []);
	} finally {
		await h.close(ctx);
	}
}

export const spawn = (...names: string[]) =>
	`await Promise.all(${JSON.stringify(names)}.map((name) => tools.pi__subagents__tools__spawn({ name, task: "agent:" + name })));`;
export const write = (input: object) => `await tools.hc__ampi__swarm__write(${JSON.stringify(input)})`;
/** Milliseconds between two status messages. */
export const every = (ms: number) => `await tools.hc__ampi__swarm__status({ minutes: ${ms / 60_000} });`;

/** What agents and the ledger said to a conversation, with who sent it. */
export async function inputs(h: TestHarness, conversation: ConversationId) {
	const { durable } = await h.harness(ctx);
	const log = await durable.conversation(conversation, ctx);
	const page = await log!.entries({ order: "ascending" }, 500, undefined, ctx);
	return page.items.flatMap((entry) => {
		const author = inputAuthor(entry);
		return author === undefined ? [] : [{ author, text: entry.model!.map(({ content }) => textOf(content)).join("") }];
	});
}
export const notices = async (h: TestHarness) => (await inputs(h, ROOT_CONVERSATION_ID)).filter(({ author }) => author.kind === "plugin").map(({ text }) => text);
export async function named(h: TestHarness, name: string): Promise<ConversationId> {
	const { durable } = await h.harness(ctx);
	const found = await durable.commit(async (tx) => {
		const page = await tx.scanConversations({}, 50);
		return page.items.map(({ id }) => id);
	}, ctx);
	for (const id of found) if ((await inputs(h, id))[0]?.text.includes(`agent:${name}`)) return id;
	throw new Error(`no agent ${name}`);
}
export async function live(tx: Tx, kind: string) {
	const found = [];
	for (const status of ["pending", "running", "sleeping"] as const) found.push(...(await tx.scanTasks({ kind, status }, 50)).items);
	return found;
}
/** Every delivery made, every swarm's rest told and every agent idle. The clock may sleep on. */
export async function quiet(h: TestHarness, within = 30_000) {
	for (const deadline = Date.now() + within; ; ) {
		const { durable } = await h.harness(ctx);
		await durable.waitForIdle(ctx);
		const left = await durable.commit(async (tx) => [
			...(await live(tx, WAKE)), ...(await live(tx, WATCH)), ...(await live(tx, "pi.subagents.reporter")),
		].length, ctx);
		if (left === 0) return durable.waitForIdle(ctx);
		assert.ok(Date.now() < deadline, "the ledger's tasks ended");
		await new Promise((resolve) => setTimeout(resolve, 50));
	}
}
