// A single authorized chapter window. Durable stores only an opaque nonce and a null result;
// the worker keeps the prompt and answer in memory. No conversation submission, tools or retries.
import {
	awaitWithContext,
	BACKGROUND_CONTEXT,
	type Context,
	uuidv7,
	withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import { type ConversationKey, conversationKey } from "@earendil-works/pi-roam/v1/harness";
import {
	type AssistantMessage,
	type Conversation,
	defineExtension,
	defineTask,
	type Harness,
	type TaskId,
} from "@earendil-works/pi-roam/v1/worker";
import { ampiPlugin } from "../plugin.ts";
import type { ModelAnswer, ModelInput } from "./types.ts";

type Expected = { provider: string; model: string; conversation: ConversationKey };
type Job = {
	expected: Expected;
	input: ModelInput;
	valid: () => boolean;
	signal: AbortSignal;
	attempted: boolean;
	answer?: ModelAnswer;
};

// The worker's Models registry keys by provider thing. Its native adapter switches the wire model's
// provider to the engine name. Provider administrators control account and routing, not this plugin.
export function checkPayload(
	payload: unknown,
	sent: { provider: string; id: string; api: string },
	model: string,
) {
	if (
		sent.provider !== "deepseek" ||
		sent.api !== "openai-completions" ||
		sent.id !== model ||
		!payload ||
		typeof payload !== "object" ||
		!("model" in payload) ||
		payload.model !== model ||
		"fallbacks" in payload ||
		"models" in payload ||
		"tools" in payload ||
		"functions" in payload ||
		"provider" in payload ||
		"providerOptions" in payload
	)
		throw new Error("Arc: unsupported model request");
}

export function answerOf(
	message: AssistantMessage,
	engine: "deepseek" | "faux",
	expected: Expected,
): ModelAnswer | undefined {
	if (
		message.provider !== engine ||
		message.model !== expected.model ||
		(engine === "deepseek" && message.api !== "openai-completions") ||
		(message.responseModel !== undefined && message.responseModel !== expected.model) ||
		(message.stopReason !== "stop" && message.stopReason !== "length") ||
		message.errorMessage ||
		message.content.some((part) => part.type === "toolCall")
	)
		return;
	const text = message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");
	if (!text.trim()) return;
	const result: ModelAnswer = { text, model: `${expected.provider}/${expected.model}` };
	if (message.stopReason === "length") result.truncated = true;
	const { input, output, cacheRead, cacheWrite, cost } = message.usage;
	if (
		[input, output, cacheRead, cacheWrite].every((n) => Number.isSafeInteger(n) && n >= 0) &&
		input + output + cacheRead + cacheWrite > 0
	) {
		result.usage = {
			input,
			output,
			cacheRead,
			cacheWrite,
			cost:
				Number.isFinite(cost.total) && (cost.total > 0 || (cost.total === 0 && cost.totalFromProvider))
					? cost.total
					: null,
		};
	}
	return result;
}

export function createChapterModel() {
	const waiting = new Map<string, Job>();
	const task = defineTask<string, { phase: "run" }, null>({
		name: ampiPlugin.id("chapter-window"),
		version: 1,
		initial: () => ({ phase: "run" }),
		phases: {
			run: async ({ input: nonce }, runtime, ctx) => {
				const job = waiting.get(nonce);
				waiting.delete(nonce); // A repeated invocation, including recovery, can never dispatch again.
				if (job) {
					try {
						const { provider, model, conversation } = job.expected;
						const { system, prompt, timeoutMs, maxOutputTokens } = job.input;
						const signal = AbortSignal.any([job.signal, runtime.signal]);
						const ref = (await runtime.agent(ctx)).model;
						const models = runtime.models;
						const exact = models.getModel(provider, model);
						if (
							conversationKey(runtime.conversationId) === conversation &&
							ref?.provider === provider &&
							ref.modelId === model &&
							exact?.provider === provider &&
							exact.id === model &&
							(exact.api === "openai-completions" || exact.api === "faux") &&
							!signal.aborted &&
							job.valid()
						) {
							const engine = exact.api === "faux" ? "faux" : "deepseek";
							let checked = false;
							job.attempted = true;
							const response = await awaitWithContext(
								models.completeSimple(
									exact,
									{
										messages: [
											{ role: "system", content: system, timestamp: 0 },
											{ role: "user", content: prompt, timestamp: 0 },
										],
									},
									{
										signal,
										cacheRetention: "none",
										disableContinuation: true,
										transport: "sse",
										maxRetries: 0,
										timeoutMs,
										maxTokens: maxOutputTokens,
										onPayload: (payload, sent) => {
											if (checked || signal.aborted || !job.valid())
												throw new Error("Arc: request cancelled");
											checkPayload(payload, sent, model);
											checked = true;
										},
									},
								),
								withAbortSignal(signal, ctx),
							);
							// The scripted provider has no HTTP payload callback.
							if ((engine === "faux" || checked) && !signal.aborted && job.valid()) {
								const answer = answerOf(response, engine, job.expected);
								if (answer) job.answer = answer;
							}
						}
					} catch {
						/* Never forward provider diagnostics or prompt material to Durable. */
					}
				}
				await runtime.commit(
					() => ({ status: "terminal", outcome: { status: "completed", result: null } }),
					ctx,
				);
			},
		},
		abort: (_task, runtime, ctx) =>
			runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx),
	});
	// The caller watches native Use, session grants and the selected provider/model. Loss aborts ctx;
	// valid() also checks those facts synchronously before dispatch and before releasing an answer.
	async function call(
		durable: Harness,
		handle: Conversation,
		expected: Expected,
		input: ModelInput,
		valid: () => boolean,
		ctx: Context,
	): Promise<ModelAnswer> {
		const unavailable = () => Object.assign(new Error("Arc: model unavailable"), { code: "unavailable" });
		if (
			!input.resolved ||
			input.model !== `${expected.provider}/${expected.model}` ||
			conversationKey(handle.id) !== expected.conversation ||
			!Number.isSafeInteger(input.timeoutMs) ||
			input.timeoutMs <= 0 ||
			input.timeoutMs > 300_000 ||
			!Number.isSafeInteger(input.maxOutputTokens) ||
			input.maxOutputTokens <= 0 ||
			input.maxOutputTokens > 16000
		)
			throw unavailable();
		const stop = new AbortController();
		const active = withAbortSignal(AbortSignal.any([stop.signal, AbortSignal.timeout(input.timeoutMs)]), ctx);
		const signal = active.abortSignal!;
		const nonce = uuidv7();
		const job: Job = { expected: { ...expected }, input: { ...input }, valid, signal, attempted: false };
		let id: TaskId<null> | undefined;
		let finished = false;
		try {
			if (signal.aborted || !valid()) throw unavailable();
			waiting.set(nonce, job);
			id = await handle.commit(
				(tx) =>
					tx.createTask(task, nonce, {
						ownership: { kind: "conversation" },
						background: true,
						abandonOnRestart: true,
						trace: "root",
					}),
				active,
			);
			const settled = await durable.waitForTask(id, active);
			finished = true;
			if (settled.state.outcome.status === "completed" && job.answer && !signal.aborted && valid())
				return job.answer;
		} catch {
			/* Only the safe, bounded failure below crosses into the chapter builder. */
		} finally {
			waiting.delete(nonce);
			if (!finished) {
				stop.abort();
				if (id !== undefined) await durable.abortTask(id, BACKGROUND_CONTEXT).catch(() => {});
			}
		}
		if (job.attempted)
			throw Object.assign(new Error("Arc: no verified model answer"), { code: "uncertain", uncertain: true });
		throw unavailable();
	}
	return { extension: defineExtension({ name: ampiPlugin.id("chapter-model"), tasks: [task] }), call };
}
