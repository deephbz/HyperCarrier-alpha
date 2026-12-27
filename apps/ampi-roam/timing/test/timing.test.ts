// Answers that arrive at known moments, on Pi Roam's real scheduler and store, and what is kept about them.
// Time is simulated, so the moments are exact. REAL=1 runs the same answers on the real clock and prints the error.
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/pi-roam/v1";
import { inputDraft } from "@earendil-works/pi-roam/v1/harness";
import {
	type Api, type AssistantMessage, createAssistantMessageEventStream, createModels, createProvider, createRegistry,
	Harness, MemoryStorage, type Model, type TranscriptContext,
} from "@earendil-works/pi-roam/v1/worker";
import { type Timing, TimingDoc } from "../contract.ts";
import { timingExtension } from "../worker.ts";

const REAL = process.env.REAL === "1";
type Kind = "text" | "thinking" | "tool";
/** `[ms after the request, kind of content]`; the answer ends at `end`. */
type Answer = { at: [number, Kind][]; end: number; fails?: true };

/** A session with this recorder, whose model gives `answers`; the entries it wrote and what was kept of each. */
async function session(t: TestContext, answers: Answer[], broken = false) {
	let time = 1_800_000_000_000;
	let timers: { at: number; run: () => void }[] = [];
	const now = () => (REAL ? Date.now() : time);
	const after = (ms: number, run: () => void) => {
		if (REAL) { const timer = setTimeout(run, ms); return () => clearTimeout(timer); }
		const timer = { at: time + Math.max(0, ms), run };
		timers.push(timer);
		return () => { timers = timers.filter((one) => one !== timer); };
	};
	const contexts: TranscriptContext[] = [];
	const model = {
		id: "m", name: "M", api: "openai-completions", provider: "p", baseUrl: "http://unused.invalid", reasoning: false, input: ["text"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 1_000_000, maxTokens: 8000,
	} as Model<Api>;
	const reply = (_model: unknown, context: TranscriptContext) => {
		contexts.push(structuredClone(context));
		const answer = answers.shift()!;
		const out = createAssistantMessageEventStream();
		const partial = {
			role: "assistant", api: model.api, provider: "p", model: "m", timestamp: now(), content: [] as object[], stopReason: "stop",
			usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
		} as unknown as AssistantMessage;
		out.push({ type: "start", partial });
		for (const [ms, kind] of answer.at) after(ms, () => {
			const content = partial.content as { type: string; text?: string; thinking?: string; arguments?: object }[];
			const type = kind === "tool" ? "toolCall" : kind;
			let index = content.findIndex((part) => part.type === type);
			if (index < 0) {
				index = content.push(kind === "tool" ? { type, id: "c", name: "absent", arguments: {} } as never : { type, [kind]: "" }) - 1;
				out.push({ type: `${kind === "tool" ? "toolcall" : kind}_start`, contentIndex: index, partial } as never);
			}
			const part = content[index]!;
			const delta = kind === "tool" ? '{"a":"b"' : "word ";
			if (kind === "tool") part.arguments = { a: "b" };
			else part[kind] += delta;
			out.push({ type: `${kind === "tool" ? "toolcall" : kind}_delta`, contentIndex: index, delta, partial } as never);
		});
		after(answer.end, () => {
			const message = { ...partial, ...(answer.fails ? { stopReason: "error", errorMessage: "invalid request" } : { stopReason: "stop" }) } as AssistantMessage;
			out.push(answer.fails ? { type: "error", reason: "error", error: message } : { type: "done", reason: "stop", message });
			out.end();
		});
		return out;
	};
	const models = createModels();
	models.setProvider(createProvider({
		id: "p", auth: { apiKey: { name: "Fixture", resolve: async () => ({ auth: {} }) } }, models: [model],
		api: { stream: () => assert.fail("not a simple request"), streamSimple: reply },
	}));
	const registry = createRegistry();
	let harness: Harness | undefined;
	const seen = { get value() { return broken ? { durable: { observeCommits: () => { throw new Error("broken"); } } } : { durable: harness }; } };
	registry.install(timingExtension(seen as never, now));
	const reports: string[] = [];
	harness = await Harness.open(new MemoryStorage(), {
		models, registry, now, onReport: (report) => { reports.push(JSON.stringify(report)); },
		setTimer: (run, delay, { background }) => (background ? undefined : after(delay, run)),
	}, ctx);
	t.after(() => harness.close(ctx));
	const root = await harness.root(ctx, { agent: { model: { provider: "p", modelId: "m" } } } as never);
	harness.resume();
	const still = async () => { for (let i = 0; i < 40; i++) await new Promise((resolve) => setImmediate(resolve)); };
	const pass = async (ms: number) => {
		if (REAL) return void (await new Promise((resolve) => setTimeout(resolve, ms + 300)));
		const end = time + ms;
		for (await still(); ; await still()) {
			const next = timers.toSorted((a, b) => a.at - b.at)[0];
			if (!next || next.at > end) break;
			timers = timers.filter((one) => one !== next);
			time = Math.max(time, next.at);
			next.run();
		}
		time = end;
	};
	return {
		contexts, reports, harness, root,
		async ask() {
			const ms = answers[0]!.end + 1_000;
			await root.submit(inputDraft({ kind: "person", person: "p" as never, name: "P" }, "Hello", []), ctx);
			await pass(ms);
		},
		async kept() {
			const entries = (await root.entries({ order: "ascending" }, 100, undefined, ctx)).items.filter(({ kind }) => kind === "pi.assistant");
			return Promise.all(entries.map(async (entry) => ({ entry, message: entry.model![0] as AssistantMessage, timing: await harness.snapshot(TimingDoc, root.id, String(entry.id), ctx) as Timing | undefined })));
		},
	};
}

const steady = (from: number, to: number, kind: Kind = "text"): [number, Kind][] => Array.from({ length: Math.floor((to - from) / 20) + 1 }, (_, i) => [from + i * 20, kind]);
/** The step in which content is seen, and what this machine adds when the clock is real. */
const near = (value: number | undefined, truth: number, by = 101) => {
	if (REAL) console.log(`true ${truth}, kept ${value}, error ${value! - truth}`);
	assert.ok(value !== undefined && Math.abs(value - truth) <= by + (REAL ? 60 : 0), `${value} is not near ${truth}`);
};

test("waiting, writing and pauses are kept to within two steps", async (t) => {
	const world = await session(t, [
		{ at: [...steady(2_000, 3_000, "thinking"), ...steady(4_200, 5_000)], end: 5_010 },
		{ at: steady(700, 1_900, "tool"), end: 2_000 },
	]);
	await world.ask(); await world.ask();
	const [first, second] = await world.kept();
	assert.equal(first!.timing!.start, first!.message.timestamp);
	assert.equal(first!.timing!.firstKind, "thinking");
	near(first!.timing!.ttft, 2_000);
	near(first!.timing!.stream, 3_000, 201);
	near(first!.timing!.stall, 1_200, 201);
	assert.equal(first!.timing!.stalls, 1);
	assert.ok(first!.timing!.updates >= 10);
	// The second answer starts from nothing: neither the first one's content nor its pause is in it.
	assert.equal(second!.timing!.firstKind, "tool");
	near(second!.timing!.ttft, 700);
	assert.equal(second!.timing!.stalls, 0);
});

test("nothing seen is absent, not zero", async (t) => {
	const world = await session(t, [{ at: [[300, "text"]], end: 301 }, { at: [], end: 400, fails: true }]);
	await world.ask(); await world.ask();
	const kept = await world.kept();
	assert.ok(kept.length >= 1);
	for (const { message, timing } of kept) assert.deepEqual(timing, { start: message.timestamp, updates: 0, resolution: 100 });
});

test("a record stays beside the conversation", async (t) => {
	const world = await session(t, [{ at: steady(200, 900), end: 901 }, { at: steady(200, 900), end: 901 }]);
	await world.ask(); await world.ask();
	const [first] = await world.kept();
	const entries = (await world.root.entries({ order: "ascending" }, 100, undefined, ctx)).items;
	assert.ok(entries.every(({ kind }) => !kind.startsWith("hc.")));
	assert.ok(!JSON.stringify([entries, world.contexts]).includes("ttft"));
	assert.ok(!JSON.stringify(first!.timing).includes("word"));
	assert.deepEqual(world.reports, []);
	assert.ok(first!.timing!.ttft);
});

test("a request does not notice a recorder that fails", async (t) => {
	const world = await session(t, [{ at: steady(200, 900), end: 901 }], true);
	const logged = t.mock.method(console, "error", () => {});
	await world.ask();
	const [only] = await world.kept();
	assert.equal(only!.message.stopReason, "stop");
	assert.equal(only!.timing, undefined);
	assert.equal(logged.mock.callCount(), 1);
});
