// Native Pi Roam subagents on one disposable server. Only the model is scripted.
import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/pi-roam/v1";
import {
	conversationId,
	conversationKey,
	inputAuthor,
	type ConversationKey,
} from "@earendil-works/pi-roam/v1/harness";
import {
	testHarness,
	testServer,
	TEST_MODEL_PROVIDER,
	type TestHarness,
} from "@earendil-works/pi-roam/v1/testing";
import {
	fauxAssistantMessage,
	fauxText,
	fauxToolCall,
	ROOT_CONVERSATION_ID,
} from "@earendil-works/pi-roam/v1/worker";
import { project } from "../../evidence/projection.ts";

const subagents = fileURLToPath(
	new URL(
		"../plugins/subagents/",
		import.meta.resolve("@earendil-works/pi-roam/tsconfig.plugin.json"),
	),
);
const ampi = fileURLToPath(new URL("../../", import.meta.url));
const workers = Array.from({ length: 10 }, (_, i) => `worker${i}`);
const main = conversationKey(ROOT_CONVERSATION_ID);

function script(code: string) {
	return fauxAssistantMessage(
		[
			fauxToolCall("codemode", {
				code,
			}),
		],
		{ stopReason: "toolUse" },
	);
}

async function evidence(h: TestHarness, conversation: ConversationKey) {
	const { durable } = await h.harness(ctx);
	const log = await durable.conversation(conversationId(conversation), ctx);
	assert.ok(log);
	const page = await log.entries({ order: "ascending" }, 200, undefined, ctx);
	assert.equal(page.next, undefined);
	return page.items.map((entry) => ({
		author: inputAuthor(entry),
		row: project({ session: h.session, conversation }, entry),
	}));
}

async function verify(h: TestHarness, followup: boolean) {
	const reports = (await evidence(h, main)).flatMap(({ author, row }) =>
		author?.kind === "subagent" ? [{ author, row }] : [],
	);
	assert.equal(reports.length, workers.length + Number(followup));
	const keys = await Promise.all(
		workers.map(async (name) => {
			const own = reports.filter(({ author }) => author.name === name);
			const messages = [`check:${name}`];
			const answers = [`finding:${name}`];
			if (followup && name === "worker7") {
				messages.push("review:revision2");
				answers.push("blocked:revision2");
			}
			assert.deepEqual(
				own.map(({ row }) => row.prose),
				answers,
			);
			const conversation = own[0]!.author.conversation;
			for (const { author } of own) {
				assert.equal(author.conversation, conversation);
				assert.equal(author.outcome, "answered");
			}
			const rows = (await evidence(h, conversation))
				.map(({ row }) => row)
				.filter((row) => row.role);
			assert.deepEqual(
				rows.filter((r) => r.role === "user").map((r) => r.prose),
				messages,
			);
			assert.deepEqual(
				rows.filter((r) => r.role === "assistant").map((r) => r.prose),
				answers,
			);
			for (const { source } of rows) {
				assert.equal(source.session, h.session);
				assert.equal(source.conversation, conversation);
				assert.equal(source.origin, conversationId(conversation));
			}
			return conversation;
		}),
	);
	assert.equal(new Set([main, ...keys]).size, workers.length + 1);
	return keys;
}

test("ten native workers retain distinct AmPi evidence and targeted delivery across worker restart", async () => {
	const server = await testServer(
		{ plugins: [TEST_MODEL_PROVIDER, ampi] },
		ctx,
	);
	try {
		const h = await testHarness(
			server,
			{ plugins: [subagents, ampi], settings: "agent thing" },
			ctx,
		);
		try {
			const seen = new Set<string>();
			const all = Promise.withResolvers<void>();
			const revised = Promise.withResolvers<void>();
			const respond: Parameters<TestHarness["respond"]>[0][number] = (
				request,
			) => {
				const last = request.messages.at(-1)!;
				const text =
					typeof last.content === "string"
						? last.content
						: last.content
								.flatMap((p) => (p.type === "text" ? [p.text] : []))
								.join("");
				if (text.includes("start swarm"))
					return script(
						`return await Promise.all(${JSON.stringify(workers)}.map(name => tools.pi__subagents__tools__spawn({ name, task: 'check:' + name })))`,
					);
				if (text.includes("target revision"))
					return script(
						`return await tools.pi__subagents__tools__send({to:'worker7', message:'review:revision2'})`,
					);
				const task = /check:(worker\d)/.exec(text);
				if (task) return fauxAssistantMessage([fauxText("finding:" + task[1])]);
				if (text.includes("review:revision2"))
					return fauxAssistantMessage([fauxText("blocked:revision2")]);
				for (const message of request.messages) {
					if (message.role !== "user") continue;
					const content = JSON.stringify(message.content);
					for (const worker of workers)
						if (content.includes("finding:" + worker)) seen.add(worker);
					if (content.includes("blocked:revision2")) revised.resolve();
				}
				if (seen.size === workers.length) all.resolve();
				return fauxAssistantMessage([fauxText("noted")]);
			};
			h.respond(Array.from({ length: 64 }, () => respond));
			assert.equal((await h.ask("start swarm", ctx)).status, "done");
			await all.promise;
			const keys = await verify(h, false);
			await h.restart(ctx);
			assert.equal((await h.ask("target revision", ctx)).status, "done");
			await revised.promise;
			assert.deepEqual(await verify(h, true), keys);
			assert.deepEqual(h.errors, []);
		} finally {
			await h.close(ctx);
		}
	} finally {
		await server.close(ctx);
	}
});
