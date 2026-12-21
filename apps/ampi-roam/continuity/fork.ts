// Session-local prefix fork. See hc-auto-compact/src/methods/fork.mjs and
// auto-compact-durable@68595f725 src/keepset.ts (MIT, © 2026 deephbz).
import type { Context } from "@earendil-works/p4/v1";
import type { AssistantMessage, GenerationHooks, HookApi } from "@earendil-works/p4/v1/worker";
import { TOO_SMALL } from "./floor.ts";
import type { Budget, Cut, Target } from "./types.ts";

type Request = Parameters<GenerationHooks["beforeProviderRequest"]>[0];
type Block = { type?: string; text?: string; cache_control?: { type: string; ttl?: string } };
type Message = { role: string; content: Block[] | string; output_config?: { effort: string } };
type Body = {
	model: string;
	messages: Message[];
	tools?: Block[];
	system?: Block[];
	thinking?: { type: string };
	output_config?: { effort: string };
	fallbacks?: unknown;
	stream: true;
};
type Source = Target & { revision?: number };
type Hold = Source & {
	task: number;
	transcript: string;
	wire?: string;
};
type Usage = {
	prompt: number;
	cacheRead: number;
	cacheWrite: number;
	output: number;
	cost?: number;
	firstTokenMs?: number;
	durationMs?: number;
};

const anthropic = {
	api: "anthropic-messages",
	provider: "anthropic",
	baseUrl: "https://api.anthropic.com",
} as const;
const routes = {
	"deepseek-flash": {
		api: "openai-completions",
		provider: "deepseek",
		baseUrl: "https://api.deepseek.com",
		cap: 4096,
	},
	"claude-fable-5-2": { ...anthropic, cap: 32000 },
	"claude-sonnet-5-5": { ...anthropic, cap: 8192 },
	"gemini-helium": {
		api: "google-generative-ai",
		provider: "google",
		baseUrl: "https://generativelanguage.googleapis.com/v1beta",
		cap: 8192,
	},
} as const;
type Route = (typeof routes)[keyof typeof routes];
export const plannerProviders = Object.values(routes).map((route) => route.provider);
export function planner(target: Target): Route | undefined {
	return Object.hasOwn(routes, target.model) ? routes[target.model as keyof typeof routes] : undefined;
}
const MAX_CHARS = 6 * 1024 * 1024;
const ANTHROPIC_FIELDS = new Set([
	"model",
	"messages",
	"tools",
	"system",
	"stream",
	"max_tokens",
	"thinking",
	"output_config",
	"betas",
	"fallbacks",
]);
const FIELDS = new Set([
	"model",
	"messages",
	"tools",
	"stream",
	"stream_options",
	"max_tokens",
	"temperature",
	"thinking",
	"reasoning_effort",
	"store",
]);

// Only these fixed labels can enter a declined receipt. Never forward a provider's error.
export const SKIP = {
	canceled: "Planner canceled",
	stale: "Stale request",
	prefix: "Provider prefix changed",
	noCut: "No matching cut",
	ineligible: "Planner not eligible",
	small: TOO_SMALL,
} as const;
type Skip = (typeof SKIP)[keyof typeof SKIP];
export class ForkFailure extends Error {
	declare kind: "declined" | "uncertain" | "fallback";
	declare usage?: Usage;
	declare reason?: "length" | Skip;
}
function refuse(reason: Skip, usage?: Usage): never {
	throw Object.assign(new ForkFailure(reason), { kind: "declined", usage, reason });
}
function fail(kind: "uncertain" | "fallback", message: string, usage?: Usage, reason?: "length"): never {
	throw Object.assign(new ForkFailure(message), { kind, usage, reason });
}

function matches(
	model: Request["model"] | undefined,
	target: Target,
	route: Route,
	provider = target.provider,
): model is Request["model"] {
	return (
		!!model &&
		model.provider === provider &&
		model.id === target.model &&
		model.api === route.api &&
		model.baseUrl === route.baseUrl &&
		model.maxTokens >= route.cap
	);
}

// Check the same held model both at dispatch and when deciding whether native handoff is safe.
export function matchesPlanner(model: Request["model"] | undefined, budget: Budget) {
	const route = planner(budget);
	return !!route && matches(model, budget, route) && model.contextWindow === budget.capacity;
}

// pi-ai's GenerateContentParameters, before @google/genai moves config fields into the wire body.
// No explicit cachedContent or transport overrides. Only the planner's own abort signal may be sent.
type GoogleBody = {
	model: string;
	contents: { role: "user" | "model"; parts: unknown[] }[];
	config: {
		tools?: unknown[];
		systemInstruction?: string;
		toolConfig?: unknown;
		thinkingConfig: { thinkingLevel: string; includeThoughts?: boolean };
		temperature?: number;
		maxOutputTokens: number;
		automaticContinuation: false;
		abortSignal?: AbortSignal;
	};
};
const GOOGLE_CONFIG = new Set([
	"tools",
	"systemInstruction",
	"toolConfig",
	"thinkingConfig",
	"temperature",
	"maxOutputTokens",
	"automaticContinuation",
	"abortSignal",
]);
function googleBody(value: unknown, target: Target): GoogleBody {
	const body = value as GoogleBody;
	if (
		body?.model !== target.model ||
		Object.keys(body).some((key) => !["model", "contents", "config"].includes(key)) ||
		!Array.isArray(body.contents) ||
		!body.contents.length ||
		body.contents.some((m) => !["user", "model"].includes(m?.role) || !Array.isArray(m.parts) || !m.parts.length) ||
		body.config?.automaticContinuation !== false ||
		Object.keys(body.config).some((key) => !GOOGLE_CONFIG.has(key)) ||
		!Number.isSafeInteger(body.config.maxOutputTokens) ||
		body.config.maxOutputTokens < 1 ||
		(body.config.temperature !== undefined && !Number.isFinite(body.config.temperature)) ||
		!["MINIMAL", "LOW", "MEDIUM", "HIGH", "XHIGH"].includes(body.config.thinkingConfig?.thinkingLevel) ||
		Object.keys(body.config.thinkingConfig).some((key) => !["thinkingLevel", "includeThoughts"].includes(key)) ||
		(body.config.tools !== undefined && !Array.isArray(body.config.tools)) ||
		(body.config.systemInstruction !== undefined && typeof body.config.systemInstruction !== "string")
	)
		refuse(SKIP.ineligible);
	const { abortSignal: _live, ...config } = body.config;
	return { model: body.model, contents: body.contents, config };
}

function bodyOf(value: unknown, target: Target, route: Route): Body | GoogleBody {
	if (route.provider === "google") return googleBody(value, target);
	const fields = route.provider === "anthropic" ? ANTHROPIC_FIELDS : FIELDS;
	const body = value as Body;
	if (
		body?.model !== target.model ||
		body.stream !== true ||
		!Array.isArray(body.messages) ||
		!body.messages.length ||
		body.messages.some((m) => !["system", "developer", "user", "assistant", "tool"].includes(m?.role)) ||
		(body.tools !== undefined && !Array.isArray(body.tools)) ||
		Object.entries(body).some(([k, v]) => v !== undefined && !fields.has(k))
	) {
		refuse(SKIP.ineligible);
	}
	return body;
}

function framingTokens(body: Body | GoogleBody) {
	const framing =
		"contents" in body
			? [body.config.tools, body.config.systemInstruction, body.config.toolConfig]
			: [body.tools, body.system, ...body.messages.filter((m) => m.role === "system" || m.role === "developer")];
	return Math.ceil(JSON.stringify(framing).length / 3.5);
}

// Measure even without an applied budget. Do not capture a transcript, request options or tool text.
export function requestEstimate(request: Request, system: number) {
	const { provider, id: model, contextWindow: capacity } = request.model;
	const target = { provider, model };
	const route = planner(target);
	if (!route || !matches(request.model, target, route)) return;
	const overhead = Math.max(system, framingTokens(bodyOf(request.payload, target, route)));
	return { ...target, capacity, overhead };
}

// pi-ai appends a content-free system effort control *after* the final cache
// marker. Only this control belongs to the next reply, not the cached history.
function anthropicPrefix(body: Body) {
	const effort = body.messages.at(-1);
	if (
		body.thinking?.type !== "adaptive" ||
		body.output_config?.effort !== "low" ||
		effort?.role !== "system" ||
		!Array.isArray(effort.content) ||
		effort.content.length ||
		!effort.output_config?.effort ||
		(body.system !== undefined && !Array.isArray(body.system))
	)
		refuse(SKIP.ineligible);
	const prefix = body.messages.slice(0, -1);
	const tail = prefix.at(-1);
	if (
		!tail ||
		!["user", "system"].includes(tail.role) ||
		!Array.isArray(tail.content) ||
		!tail.content.at(-1)?.cache_control
	)
		refuse(SKIP.ineligible);

	// pi-cache-goblin/src/plan.mjs: tools, then system, then history. Four
	// breakpoints at most, never a longer retention after a shorter one.
	let short = false,
		count = 0;
	function check(block: Block) {
		const mark = block.cache_control;
		if (mark === undefined) return;
		const ttl = mark?.ttl ?? "5m";
		if (++count > 4 || mark?.type !== "ephemeral" || !["5m", "1h"].includes(ttl) || (short && ttl === "1h"))
			refuse(SKIP.ineligible);
		short = ttl === "5m";
	}
	body.tools?.forEach(check);
	body.system?.forEach(check);
	for (const message of prefix) {
		if (Array.isArray(message.content)) message.content.forEach(check);
	}
	return prefix;
}

// Compare the native serialization to the captured one without placement
// metadata. Never strip cache_control keys inside tool inputs or schemas.
function fingerprint(body: Body, prefix: Message[]) {
	const strip = ({ cache_control: _mark, ...block }: Block) => block;
	const system = body.system?.map(strip);
	const textOnly = system?.every(
		(block) => block.type === "text" && typeof block.text === "string" && Object.keys(block).length === 2,
	);
	return JSON.stringify([
		body.thinking,
		body.output_config,
		body.tools?.map(strip),
		textOnly ? system?.map((block) => block.text).join("") : system,
		prefix.map((m) => ({
			...m,
			content: Array.isArray(m.content) ? m.content.map(strip) : [{ type: "text", text: m.content }],
		})),
	]);
}

function extend(
	route: Route,
	body: Body | GoogleBody,
	rebuilt: Body | GoogleBody,
	prompt: string,
	cap: number,
	signal: AbortSignal,
) {
	if ("contents" in body) {
		// Helium uses implicit caching. Preserve the live generation settings and every signed part.
		const prefix = ({ contents, config }: GoogleBody) =>
			JSON.stringify([contents, config.systemInstruction, config.tools, config.toolConfig]);
		if (!("contents" in rebuilt) || prefix(body) !== prefix(rebuilt)) refuse(SKIP.prefix);
		return {
			...body,
			config: { ...body.config, maxOutputTokens: cap, abortSignal: signal },
			contents: [...body.contents, { role: "user", parts: [{ text: prompt }] }],
		};
	}
	if ("contents" in rebuilt) refuse(SKIP.prefix);
	if (route.provider === "anthropic") {
		const prefix = anthropicPrefix(body);
		if (fingerprint(body, prefix) !== fingerprint(rebuilt, anthropicPrefix(rebuilt))) refuse(SKIP.prefix);
		// Both models force adaptive thinking: no separate thinking budget. Keep
		// historical effort/signatures and use low effort for this answer only.
		// Never opt into pi-ai's automatic server-side substitution to Opus.
		const { fallbacks: _unused, ...base } = body;
		return {
			...base,
			max_tokens: cap,
			messages: [
				...prefix,
				{ role: "user", content: [{ type: "text", text: prompt }] },
				{ role: "system", content: [], output_config: { effort: "low" } },
			],
		};
	}
	if (JSON.stringify([rebuilt.messages, rebuilt.tools]) !== JSON.stringify([body.messages, body.tools]))
		refuse(SKIP.prefix);
	return { ...body, max_tokens: cap, messages: [...body.messages, { role: "user", content: prompt }] };
}

// Durable leads with the first system message in the generation view but
// summarizes contributions in entry order. Never skip a user or tool result.
function covers(live: Cut["messages"], selected: Cut["messages"], baseline?: Cut["messages"][number]) {
	if (!selected.length || selected.length > live.length) return false;
	if (selected.some((m) => m.role === "assistant" && (m.stopReason === "error" || m.stopReason === "aborted")))
		return false;
	const same = (ordered: Cut["messages"]) => JSON.stringify(live.slice(0, ordered.length)) === JSON.stringify(ordered);
	const system = selected.findIndex((m) => m.role === "system");
	// After compaction, Durable leads the live view with a new system baseline. If the cut is
	// inside the retained range, that baseline comes *after* the cut in contribution order.
	// Require the exact baseline from the active view; the selected head and all messages still match.
	if (system === -1 && baseline?.role === "system") return same([baseline, ...selected]);
	if (same(selected)) return true;
	return system > 0 && same([selected[system], ...selected.slice(0, system), ...selected.slice(system + 1)]);
}

function measure({ usage }: AssistantMessage): Usage {
	const { input, cacheRead, cacheWrite, output, cost } = usage;
	if (![input, cacheRead, cacheWrite, output].every((n) => Number.isSafeInteger(n) && n >= 0))
		fail("uncertain", "Invalid planner usage");
	const prompt = input + cacheRead + cacheWrite;
	if (prompt === 0 || !Number.isSafeInteger(prompt)) fail("uncertain", "Missing planner usage");
	return { prompt, cacheRead, cacheWrite, output, ...(Number.isFinite(cost?.total) ? { cost: cost.total } : {}) };
}

export function createFork() {
	const holds = new Map<number, Hold>();
	const waiting = new Map<number, () => void>();
	function clear(id: number) {
		waiting.get(id)?.();
		holds.delete(id);
	}

	// The native background task can start before either generation hook.
	// Only that task waits. A timeout, cancellation or clear is not a capture.
	async function prefix(id: number, ctx: Context) {
		if (!holds.get(id)?.wire && !ctx.abortSignal?.aborted) {
			if (waiting.has(id) || waiting.size >= 4) refuse(SKIP.canceled);
			await new Promise<void>((resolve) => {
				const finish = () => {
					clearTimeout(timer);
					ctx.abortSignal?.removeEventListener("abort", finish);
					waiting.delete(id);
					resolve();
				};
				const timer = setTimeout(finish, 500);
				ctx.abortSignal?.addEventListener("abort", finish, { once: true });
				waiting.set(id, finish);
			});
		}
		return holds.get(id);
	}

	// Generation hooks are observational. Never wait for a planner or affect generation.
	function observe(messages: Cut["messages"], api: HookApi, ctx: Context, target: Source) {
		const id = api.conversationId;
		holds.delete(id);
		try {
			if (ctx.abortSignal?.aborted || !planner(target) || !target.provider) return;
			const transcript = JSON.stringify(messages);
			if (transcript.length > MAX_CHARS) return;
			if (holds.size >= 4) clear(holds.keys().next().value!);
			holds.set(id, {
				provider: target.provider,
				model: target.model,
				revision: target.revision,
				task: api.taskId,
				transcript,
			});
		} catch {
			clear(id);
		}
	}

	async function capture(request: Request, api: HookApi, ctx: Context, target: Source) {
		const id = api.conversationId;
		const hold = holds.get(id);
		if (!hold || hold.task !== api.taskId) return;
		const route = planner(target);
		try {
			if (
				ctx.abortSignal?.aborted ||
				hold.revision !== target.revision ||
				hold.provider !== target.provider ||
				!route ||
				target.model !== hold.model ||
				!matches(request.model, target, route) ||
				!matches(api.models.getModel(target.provider, target.model), target, route)
			)
				return clear(id);
			const body = bodyOf(request.payload, target, route);
			if (route.provider === "anthropic" && "messages" in body) anthropicPrefix(body);
			const wire = JSON.stringify(body);
			if (wire.length > MAX_CHARS) return clear(id);
			hold.wire = wire;
			waiting.get(id)?.();
		} catch {
			clear(id);
		}
	}

	async function plan(
		cut: Cut & { baseline?: Cut["messages"][number]; maxOverhead?: number },
		api: HookApi,
		ctx: Context,
		budget: Budget,
		prompt: string,
		valid: () => boolean,
		outputCap?: number,
	) {
		const id = api.conversationId;
		if (!valid() || ctx.abortSignal?.aborted) refuse(SKIP.canceled);
		const route = planner(budget);
		if (!route) refuse(SKIP.ineligible);
		const cap = outputCap ?? route.cap;
		if (!Number.isSafeInteger(cap) || cap < 1 || cap > route.cap) refuse(SKIP.ineligible);
		const hold = await prefix(id, ctx);
		if (!valid() || ctx.abortSignal?.aborted) refuse(SKIP.canceled);
		if (
			!hold ||
			budget.model !== hold.model ||
			(hold.revision !== undefined && hold.revision !== budget.revision) ||
			hold.provider !== budget.provider ||
			!prompt.trim()
		)
			refuse(SKIP.stale);
		const wire = hold.wire;
		if (!wire) refuse(SKIP.stale);
		const messages: Cut["messages"] = JSON.parse(hold.transcript);
		if (!covers(messages, cut.messages, cut.baseline)) refuse(SKIP.stale);
		const body = bodyOf(JSON.parse(wire), budget, route);
		const overhead = framingTokens(body);
		if (
			(cut.maxOverhead !== undefined && overhead > cut.maxOverhead) ||
			Math.ceil((wire.length + prompt.length) / 3.5) + cap >= budget.capacity
		)
			refuse(SKIP.small);
		const signal = AbortSignal.any([
			AbortSignal.timeout(route.provider === "anthropic" ? 900_000 : 120_000),
			...(ctx.abortSignal ? [ctx.abortSignal] : []),
		]);
		const current = () => {
			const model = api.models.getModel(budget.provider, budget.model);
			if (!valid() || signal.aborted) refuse(SKIP.canceled);
			if (holds.get(id) !== hold || hold?.wire !== wire) refuse(SKIP.stale);
			if (
				!matches(model, budget, route) ||
				!Number.isSafeInteger(budget.capacity) ||
				model.contextWindow !== budget.capacity
			)
				refuse(SKIP.ineligible);
			return model;
		};
		const ref = (await api.agent(ctx).catch(() => refuse(SKIP.ineligible))).model;
		if (ref?.modelId !== budget.model || ref.provider !== budget.provider) refuse(SKIP.ineligible);
		const model = current();
		let sent = false;
		// pi-ai may translate an exception in onPayload into a generic stream error. Keep the
		// local refusal, not that error or any of the provider's text, for the receipt.
		let refusal: ForkFailure | undefined;
		try {
			// Roam holds the model by thing id, resolves auth itself, then passes
			// pi-ai's native provider id and effective destination to onPayload.
			const started = performance.now();
			const stream = api.models.streamSimple(
				model,
				{ messages: [...messages] },
				{
					maxTokens: cap,
					// A live Anthropic reply can only be continued once. Replay the full marked
					// prefix (including live betas), never claim or update the session's thread.
					...(route.provider === "anthropic" ? { reasoning: "low" as const, disableContinuation: true } : {}),
					maxRetries: 0,
					signal,
					onPayload(payload, destination) {
						if (sent) fail("uncertain", "Planner outcome unknown");
						if (refusal) throw refusal;
						try {
							current();
							if (
								!matches(destination, budget, route, route.provider) ||
								destination.contextWindow !== budget.capacity
							)
								refuse(SKIP.ineligible);
							const next = extend(route, body, bodyOf(payload, budget, route), prompt, cap, signal);
							sent = true;
							return next;
						} catch (error) {
							if (error instanceof ForkFailure) refusal = error;
							throw error;
						}
					},
				},
			);
			// completeSimple is streamSimple(...).result(). Time observable output, not setup,
			// headers or empty block starts. The final message alone determines the plan.
			let firstTokenMs: number | undefined;
			for await (const event of stream) {
				if (firstTokenMs === undefined && (event.type === "text_delta" || event.type === "thinking_delta") && event.delta)
					firstTokenMs = Math.round(performance.now() - started);
			}
			const response = await stream.result();
			const durationMs = Math.round(performance.now() - started);
			if (refusal) throw refusal;
			if (!sent) refuse(SKIP.ineligible);
			if (signal.aborted || response.stopReason === "error" || response.stopReason === "aborted")
				fail("uncertain", "Planner outcome unknown");
			const usage = measure(response);
			usage.durationMs = durationMs;
			if (firstTokenMs !== undefined) usage.firstTokenMs = firstTokenMs;
			if (!valid()) refuse(SKIP.canceled, usage);
			if (response.responseModel && response.responseModel !== budget.model) refuse(SKIP.ineligible, usage);
			if (response.stopReason === "length") fail("fallback", "Planner hit its output cap", usage, "length");
			if (response.stopReason !== "stop" || response.content.some((c) => c.type === "toolCall"))
				fail("fallback", "Planner did not finish with text", usage);
			const text = response.content
				.filter((c) => c.type === "text")
				.map((c) => c.text)
				.join("");
			if (!text.trim()) fail("fallback", "Empty planner response", usage);
			return { text, usage, overhead, prefixMatched: true as const };
		} catch (error) {
			if (refusal) throw refusal;
			if (error instanceof ForkFailure) throw error;
			if (!sent) refuse(SKIP.ineligible);
			fail("uncertain", "Planner outcome unknown");
		}
	}

	return { observe, capture, plan, clear };
}
