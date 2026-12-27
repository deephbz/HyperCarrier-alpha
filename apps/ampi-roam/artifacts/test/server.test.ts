// Real Pi Roam worker, native Markdown and signed-in client. Only the model replies are scripted.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as context, idOf, sessionOf, ThingsList, until, withTicks } from "@earendil-works/pi-roam/v1";
import { INPUT_ENTRY, inputAuthor } from "@earendil-works/pi-roam/v1/harness";
import { DocumentKind } from "@earendil-works/pi-roam/v1/markdown-documents";
import { makeThing, makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { AgentConversation, AgentKind, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	ids,
	owner,
	TEST_MODEL_PROVIDER,
	testModelProvider,
	testServer,
	thingsStore,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import type { ConversationView } from "@earendil-works/pi-roam/v1/web";
import { capture, delivery, prepare } from "../feedback.ts";
import { Branch } from "./branch/contract.ts";

test("an edited report keeps its captured quote; retries place one input and a leader change blocks redirection", async (t) => {
	const server = await testServer({ plugins: [TEST_MODEL_PROVIDER, `${import.meta.dirname}/branch`] }, context);
	t.after(() => server.close(context));
	const user = await owner(server, context);
	const pi = (await thingsStore(server.host, context)).pi;
	const provider = await testModelProvider(server, { workspace: pi, by: user, script: ["Recorded."] }, context);
	const markdown = "# Release\n\nInspect the baseline.";
	const { session, document } = await server.host.root(async (ctx) => {
		const things = await ctx.get(Things, {});
		const by = { kind: "person", person: user.person } as const;
		const { workspace } = await makeWorkspace(
			things,
			SessionWorkspace,
			{
				workspace: pi,
				name: "Review",
				input: { model: { provider, model: ids.model("faux-1"), thinking: "off" } },
				by,
			},
			ctx,
		);
		const { thing } = await makeThing(
			things,
			DocumentKind,
			{ workspace, name: "Report", input: { markdown }, by },
			ctx,
		);
		return { session: sessionOf(workspace), document: thing };
	}, context);
	const client = await server.client(user, context);
	await client.root(async (ctx) => {
		const list = await ctx.get(ThingsList, { workspace: session, kind: AgentKind.name, from: "here" });
		const [row] = (await until(list.list, (page) => page.rows.length > 0, within("agent", ctx))).rows;
		const agent = await ctx.get(AgentKind.contract, { workspace: session, thing: idOf(AgentKind, row!)! });
		const conversation = (await until(agent.main, (key) => key !== null, within("leader", ctx)))!;
		const doc = await ctx.get(DocumentKind.contract, { workspace: session, thing: document });
		const snapshot = await capture((await doc.readText!({}, ctx)).markdown);
		const dest = { session, conversation, document };
		const request = prepare(dest, snapshot, { start: 11, end: markdown.length }, "Which baseline?")!;
		await doc.writeText!({ markdown: "# Replaced" }, ctx);
		assert.equal((await doc.readText!({}, ctx)).markdown, "# Replaced");
		const feed = withTicks(await ctx.get(AgentConversation, { session, conversation }), "read", "send")!;
		const deliver = async () => {
			const input = delivery(request, session, agent.main.value ?? undefined, document);
			if (!input) return false;
			await feed.submit(input, ctx);
			return true;
		};
		assert.equal(await deliver(), true);
		assert.equal(await deliver(), true);
		// A separate follow-up is a queue barrier: inspect the committed entries through that turn, not the first echo.
		await feed.submit({ parts: ["End of review."], whenBusy: "followUp", requestId: "barrier" }, ctx);
		const entries = (value: unknown) => (value as ConversationView | null)?.entries ?? [];
		const view = await until(
			feed.view,
			(value) =>
				entries(value).some(
					(entry) => entry.kind === INPUT_ENTRY && JSON.stringify(entry.model).includes("End of review."),
				),
			within("barrier input", ctx),
		);
		const inputs = entries(view).filter((entry) => entry.kind === INPUT_ENTRY);
		assert.equal(inputs.length, 2);
		const [first] = inputs;
		assert.deepEqual(inputAuthor(first), { kind: "person", person: user.person, name: user.name });
		const content = first!.model?.[0]?.content;
		assert.ok(Array.isArray(content));
		const part = content.at(-1);
		assert.ok(part?.type === "text");
		assert.equal(part.text, request.text);
		const [, metadata, note] = part.text.split("\n");
		assert.deepEqual(JSON.parse(metadata!), {
			...dest,
			sha256: createHash("sha256").update(markdown).digest("hex"),
			rangeUtf16LF: [11, markdown.length],
			quote: "Inspect the baseline.",
		});
		assert.equal(note, "Comment: Which baseline?");
		const next = await server.host.root(
			async (worker) => (await worker.get(Branch, { session })).create({}, worker),
			context,
		);
		await agent.setMain!({ conversation: next }, ctx);
		await until(agent.main, (key) => key === next, within("new leader", ctx));
		assert.equal(await deliver(), false);
		const replacement = withTicks(await ctx.get(AgentConversation, { session, conversation: next }), "read")!;
		const fresh = await until(replacement.view, (value) => value !== null, within("replacement conversation", ctx));
		assert.equal(
			entries(fresh).some((entry) => entry.kind === INPUT_ENTRY),
			false,
		);
	}, context);
});
