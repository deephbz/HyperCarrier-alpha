// Durable's real scheduler and pi-ai's real request code. No network: a script answers each request.
import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import { BACKGROUND_CONTEXT as ctx, obj } from "@earendil-works/pi-roam/v1";
import {
	type Api,
	type AssistantMessage,
	type Conversation,
	createAssistantMessageEventStream,
	createModels,
	createProvider,
	createRegistry,
	defineExtension,
	defineTool,
	Harness,
	MemoryStorage,
	type Model,
	type SimpleStreamOptions,
	type TranscriptContext as ModelContext,
} from "@earendil-works/pi-roam/v1/worker";
import { PROMPT } from "../prompt.ts";
import { turnCompaction } from "../turn.ts";
import type { Receipt } from "../types.ts";

export const WINDOW = 200_000;
export type Kind = "live" | "turn" | "native";
export type Call = { kind: Kind; context: ModelContext; options: SimpleStreamOptions | undefined; body?: unknown };
export type Answer = { text?: string; tool?: string; error?: string; tokens?: number; stop?: "length"; wait?: Promise<void> };
type Stream = (model: Model<Api>, context: ModelContext, options?: SimpleStreamOptions) => { result(): Promise<unknown> };

/** Called before every commit, reply and tool result: a seeded one replays one timing. */
export type Pause = () => Promise<void>;
/** Every stored commit, in order. A process that dies after commit n leaves exactly the first n. */
export type Log = Parameters<MemoryStorage["commit"]>[0][number][];
export class LoggedStorage extends MemoryStorage {
	readonly #log: Log;
	readonly #pause: Pause;
	#last: Promise<unknown> = Promise.resolve();
	constructor(log: Log, pause: Pause = async () => {}) { super(); this.#log = log; this.#pause = pause; }
	override commit(...[batches, receive, call]: Parameters<MemoryStorage["commit"]>) {
		const done = this.#last.then(this.#pause).then(() =>
			super.commit(batches, (at, seq) => { this.#log.push(structuredClone(batches[at]!)); receive(at, seq); }, call));
		this.#last = done.catch(() => {});
		return done;
	}
}

const aborted = (signal?: AbortSignal) => new Promise<void>((end) => {
	if (signal?.aborted) end();
	else signal?.addEventListener("abort", () => end());
});

/** A conversation whose replies `answer` scripts. `wire` builds the vendor's real request body for each call. */
export async function open(
	t: TestContext,
	answer: (call: Call, nth: number) => Answer,
	{ base, wire, keepRecentTokens = 1, log, pause }: { base?: Model<Api>; wire?: Stream; keepRecentTokens?: number; log?: Log; pause?: Pause } = {},
) {
	const model = {
		id: "any-model", name: "Any", api: "openai-completions", baseUrl: "http://unused.invalid", reasoning: true, input: ["text"],
		cost: { input: 1, output: 1, cacheRead: 0.1, cacheWrite: 1 }, maxTokens: 8000,
		...base, provider: "held", contextWindow: WINDOW,
	} as Model<Api>;
	const calls: Call[] = [], receipts: Receipt[] = [], errors: string[] = [];
	const streamSimple = (m: Model<Api>, context: ModelContext, options?: SimpleStreamOptions) => {
		const out = createAssistantMessageEventStream();
		void (async () => {
			const said = JSON.stringify(context.messages);
			const kind: Kind = said.includes(JSON.stringify(PROMPT).slice(1, 60))
				? "turn"
				: said.includes("context summarization assistant") ? "native" : "live";
			const call: Call = { kind, context: structuredClone(context), options };
			calls.push(call);
			if (wire)
				await wire({ ...m, provider: base!.provider }, context, {
					...options, apiKey: KEY, maxRetries: 0, transport: "sse",
					async onPayload(payload) {
						call.body = JSON.parse(JSON.stringify(payload));
						throw new Error("captured");
					},
				}).result();
			const nth = calls.filter((c) => c.kind === kind).length;
			const reply = { ...answer(call, nth) };
			const stop = options?.signal;
			await pause?.();
			if (reply.wait) await Promise.race([reply.wait, aborted(stop)]);
			if (stop?.aborted) reply.error = "stopped";
			const input = reply.tokens ?? 100;
			const message = {
				role: "assistant",
				content: reply.error ? [] : [
					{ type: "thinking", thinking: `thought ${kind} ${nth}`, thinkingSignature: signature(m.api, `${kind}${nth}`) },
					reply.tool
						? { type: "toolCall", id: m.api.includes("responses") ? `call_${nth}|fc_${nth}` : `call0000${nth}`, name: reply.tool, arguments: {} }
						: { type: "text", text: reply.text ?? `${kind} ${nth}` },
				],
				api: m.api, provider: base?.provider ?? m.provider, model: m.id,
				usage: { input, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: input, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0.01 } },
				stopReason: stop?.aborted ? "aborted" : reply.error ? "error" : reply.tool ? "toolUse" : (reply.stop ?? "stop"),
				...(reply.error && { errorMessage: reply.error }),
				timestamp: 1,
			} as AssistantMessage;
			if (reply.error) out.push({ type: "error", reason: message.stopReason as "error", error: message });
			else {
				out.push({ type: "start", partial: message });
				out.push({ type: "done", reason: message.stopReason as "stop", message });
			}
			out.end();
		})().catch((error) => { errors.push(String(error)); out.end(); });
		return out;
	};
	const models = createModels();
	models.setProvider(createProvider({
		id: "held", auth: { apiKey: { name: "Fixture", resolve: async () => ({ auth: {} }) } }, models: [model],
		api: { stream: () => assert.fail("not a simple request"), streamSimple },
	}));
	const registry = createRegistry();
	let looking: Promise<void> | undefined;
	const tools = [defineTool({
		name: "look", description: "look", parameters: obj({}),
		execute: async (_, _api, { abortSignal }) => {
			await pause?.();
			await Promise.race([looking, aborted(abortSignal).then(() => { throw new Error("stopped"); })]);
			return { output: [{ type: "text", text: "RAW EVIDENCE" }] };
		},
	})];
	registry.install(defineExtension({ name: "fixture", tools }));
	let harness: Harness, root: Conversation;
	registry.install(turnCompaction({
		conversation: (id, c) => harness.conversation(id, c),
		report: async (_, receipt) => { receipts.push(receipt); },
	}));
	const written: Log = [];
	const storage = new LoggedStorage(written, pause);
	for (const batch of log ?? []) await storage.commit([batch], () => {}, ctx);
	harness = await Harness.open(storage, {
		models, registry, onReport: (r) => errors.push(String((r.error as Error).message)),
		settings: { retry: { enabled: false }, afterFailedRun: "continue", stream: { cacheRetention: "long" } },
	}, ctx);
	t.after(() => harness.close(ctx));
	root = await harness.root(ctx, { agent: { model: { provider: "held", modelId: model.id }, thinkingLevel: "high" } });
	if (!log) await root.configure({ tools, compaction: { keepRecentTokens } }, ctx);
	harness.resume();
	const send = (content: string) => root.submit({ type: "input", content, whenBusy: "followUp" }, ctx);
	const settle = async () => {
		for (const { record } of (await harness.inspect(ctx)).tasks)
			if (record.kind === "pi.compaction") await harness.waitForTask(record.id, ctx);
		await root.waitForIdle(ctx);
	};
	return {
		calls, receipts, errors, harness, root, send, settle, log: written,
		of: (kind: Kind) => calls.filter((c) => c.kind === kind),
		hold(work: Promise<void>) { looking = work; },
		async say(content: string) {
			const outcome = await (await send(content)).wait(ctx);
			assert.equal(outcome.status, "done", JSON.stringify([outcome, errors]));
			await settle();
		},
		async compact(instructions?: string) {
			await harness.waitForTask(await root.compact(instructions, ctx), ctx);
			await settle();
		},
		head: async () => JSON.stringify((await root.context(ctx)).head?.model ?? null),
	};
}

// A Codex request needs an account id in its token; every other API takes any string.
export const KEY = `x.${Buffer.from(JSON.stringify({ "https://api.openai.com/auth": { chatgpt_account_id: "a" } })).toString("base64url")}.x`;
export const HIDDEN = "HIDDEN-THOUGHT-";
function signature(api: string, id: string) {
	if (api === "openai-completions") return "reasoning_content";
	if (api.startsWith("openai-")) return JSON.stringify({ type: "reasoning", id: `rs_${id}`, summary: [], encrypted_content: HIDDEN + id });
	return Buffer.from(HIDDEN + id.padEnd(9, "-")).toString("base64");
}
