// The ledger on Pi Roam's real scheduler with simulated time, a scripted model and a store that keeps every commit.
// Nothing here waits for a real clock: the same seed gives the same run, and hours pass in milliseconds.
import assert from "node:assert/strict";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/pi-roam/v1";
import { conversationKey, inputAuthor, inputDraft } from "@earendil-works/pi-roam/v1/harness";
import {
	type Api, type AssistantMessage, type ConversationId, createAssistantMessageEventStream, createModels, createProvider,
	createRegistry, type Extension, Harness, InboxDoc, LiveDoc, MemoryStorage, type Model, ROOT_CONVERSATION_ID, type SimpleStreamOptions,
	type TranscriptContext,
} from "@earendil-works/pi-roam/v1/worker";
import type { Rows } from "../ledger.ts";
import { Ledger, swarmExtension } from "../worker.ts";
import { CLOCK, live, WAKE } from "./session.ts";

export type Reply = { tool: string; input: object } | { fail: true } | "ok";
/** `said`: everything the request shows the agent. */
export type Script = (agent: string, last: string, world: World, said: readonly string[]) => Reply | Promise<Reply>;
/** Another part beside the ledger, given the same registries. `opened` runs once a process is up. */
export type Part = (...registries: Parameters<typeof swarmExtension>) => { extension: Extension; opened?: () => Promise<void> };
type Log = Parameters<MemoryStorage["commit"]>[0][number][];

const toolName = (tool: string) => (tool.includes("_") ? tool : `hc__ampi__swarm__${tool}`);

/** What outlives a process: the store, the time, and who the agents are. */
export class Machine {
	now = 1_800_000_000_000;
	log: Log = [];
	readonly agents = new Map<ConversationId, string>();
	readonly archived = new Set<ConversationId>();
	readonly latency: () => number;
	readonly model: Script;
	/** What the provider says of a request that fails. */
	error = "invalid request";
	part?: Part;
	constructor(model: Script, latency = () => 1_000) { this.model = model; this.latency = latency; }
	/** This machine as it was after `commits` of its commits. */
	at(commits: number): Machine {
		const past = new Machine(this.model, this.latency);
		past.now = this.now;
		past.log = this.log.slice(0, commits);
		past.error = this.error;
		if (this.part) past.part = this.part;
		for (const [id, name] of this.agents) past.agents.set(id, name);
		return past;
	}
}

class LoggedStorage extends MemoryStorage {
	readonly #log: Log;
	constructor(log: Log) { super(); this.#log = log; }
	override commit(...[batches, receive, call]: Parameters<MemoryStorage["commit"]>) {
		return super.commit(batches, (at, seq) => { this.#log.push(structuredClone(batches[at]!)); receive(at, seq); }, call);
	}
}

export class World {
	readonly errors: string[] = [];
	#requests = 0;
	readonly machine: Machine;
	harness!: Harness;
	#timers: { at: number; run: () => void }[] = [];
	private constructor(machine: Machine) { this.machine = machine; }

	/** Starts the process on what the machine has stored. */
	static async open(machine: Machine, agents: readonly string[] = []): Promise<World> {
		const world = new World(machine);
		const { log } = machine;
		machine.log = [];
		const storage = new LoggedStorage(machine.log);
		for (const batch of log) await storage.commit([batch], () => {}, ctx);
		const settings = () => ({
			known: true as const, ended: false, main: conversationKey(ROOT_CONVERSATION_ID),
			conversations: new Map([...machine.agents].map(([id, name]) => [conversationKey(id), name === "main" ? {} : { name, archived: machine.archived.has(id) }])),
		});
		const registryOf = (value: () => unknown) => ({
			get value() { return value(); },
			watch: async () => ({ value: value(), start() {}, stop: async () => ({ kind: "stopped" }), closed: new Promise(() => {}) }),
		});
		const [source, session] = [registryOf(settings), registryOf(() => ({ durable: world.harness }))] as unknown as Parameters<typeof swarmExtension>;
		const extension = swarmExtension(source, session);
		// Without code mode the model calls the tools itself.
		const part = machine.part?.(source, session);
		const tools = [...extension.tools!, ...(part?.extension.tools ?? [])].map((tool) => ({ ...tool, scope: undefined }));
		const registry = createRegistry();
		registry.install({ ...extension, tools } as Parameters<typeof registry.install>[0]);
		if (part) registry.install({ ...part.extension, tools: [] });
		const model = {
			id: "scripted", name: "Scripted", api: "openai-completions", provider: "held", baseUrl: "http://unused.invalid", reasoning: false,
			input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 1_000_000, maxTokens: 8000,
		} as Model<Api>;
		const models = createModels();
		models.setProvider(createProvider({
			id: "held", auth: { apiKey: { name: "Fixture", resolve: async () => ({ auth: {} }) } }, models: [model],
			api: { stream: () => assert.fail("not a simple request"), streamSimple: (_model, context, options) => world.#answer(model, context, options) },
		}));
		world.harness = await Harness.open(storage, {
			models, registry, now: () => machine.now++, // Time passes within a commit too.
			onReport: (report) => report.kind !== "task_interrupted" && world.errors.push(`${report.kind}: ${String((report as { error?: Error }).error?.message)}`),
			setTimer: (run, delay, { background }) => {
				if (background) return undefined;
				const timer = { at: machine.now + Math.max(0, delay), run };
				world.#timers.push(timer);
				return () => { world.#timers = world.#timers.filter((one) => one !== timer); };
			},
		}, ctx);
		const agent = { model: { provider: "held", modelId: "scripted" }, tools };
		if (log.length === 0) {
			const root = await world.harness.root(ctx, { agent } as Parameters<Harness["root"]>[1]);
			await root.configure({ tools } as Parameters<typeof root.configure>[0], ctx);
			machine.agents.set(root.id, "main");
			for (const name of agents) {
				const own = await world.harness.createConversation({ ownership: { kind: "ownerless" } }, ctx);
				await own.configure(agent as unknown as Parameters<typeof own.configure>[0], ctx);
				machine.agents.set(own.id, name);
			}
		}
		world.harness.resume();
		await part?.opened?.();
		// An agent is told apart by the first message of its conversation, as its spawn task would be.
		if (log.length === 0) for (const name of machine.agents.values()) await world.say(name, "Hello");
		if (log.length === 0) await world.pass(10_000);
		return world;
	}

	#answer(model: Model<Api>, context: TranscriptContext, options?: SimpleStreamOptions) {
		const out = createAssistantMessageEventStream();
		const said = context.messages.filter(({ role }) => role !== "system").map(({ content }) => (typeof content === "string" ? content
			: (content as { type: string; text?: string }[]).map((part) => part.text ?? JSON.stringify(part)).join("\n")));
		const agent = /agent:([\w/]+)/.exec(said[0]!)![1]!;
		this.#requests++;
		const finish = async () => {
			const reply = said.at(-1)!.endsWith("Hello") ? "ok" : options?.signal?.aborted ? { fail: true as const } : await this.machine.model(agent, said.at(-1)!, this, said);
			const failed = typeof reply === "object" && "fail" in reply;
			const message = {
				role: "assistant", api: model.api, provider: model.provider, model: model.id, timestamp: this.machine.now,
				content: reply === "ok" ? [{ type: "text", text: "ok" }] : failed ? []
					: [{ type: "toolCall", id: `call${this.#requests}`, name: toolName((reply as { tool: string }).tool), arguments: (reply as { input: object }).input }],
				usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
				stopReason: options?.signal?.aborted ? "aborted" : failed ? "error" : reply === "ok" ? "stop" : "toolUse",
				...(failed ? { errorMessage: this.machine.error } : {}),
			} as AssistantMessage;
			if (failed) out.push({ type: "error", reason: message.stopReason as "error", error: message });
			else {
				out.push({ type: "start", partial: message });
				out.push({ type: "done", reason: message.stopReason as "stop", message });
			}
			out.end();
		};
		let done = false;
		const once = () => { if (!done) { done = true; void finish().catch((error) => { this.errors.push(String(error)); out.end(); }); } };
		this.#timers.push({ at: this.machine.now + (said.at(-1)!.endsWith("Hello") ? 1_000 : this.machine.latency()), run: once });
		options?.signal?.addEventListener("abort", once);
		return out;
	}

	/** Lets everything that needs no time happen. */
	async still(): Promise<void> {
		for (let calm = 0, seen = ""; calm < 4; ) {
			await new Promise((resolve) => setImmediate(resolve));
			const now = `${this.machine.log.length} ${this.#requests} ${this.#timers.length}`;
			calm = now === seen ? calm + 1 : 0;
			seen = now;
		}
	}
	/** Lets `ms` pass, one timer after the other. */
	async pass(ms: number): Promise<void> {
		const end = this.machine.now + ms;
		await this.still();
		for (;;) {
			const next = this.#timers.reduce<{ at: number; run: () => void } | undefined>((first, one) => (first === undefined || one.at < first.at ? one : first), undefined);
			if (next === undefined || next.at > end) break;
			this.#timers = this.#timers.filter((one) => one !== next);
			this.machine.now = Math.max(this.machine.now, next.at);
			next.run();
			await this.still();
		}
		this.machine.now = Math.max(this.machine.now, end);
	}
	id(agent: string): ConversationId {
		return [...this.machine.agents].find(([, name]) => name === agent)![0];
	}
	async say(agent: string, text: string): Promise<void> {
		const to = (await this.harness.conversation(this.id(agent), ctx))!;
		await to.submit(inputDraft({ kind: "person", person: "p" as never, name: "P" }, `agent:${agent} ${text}`, []), ctx);
		await this.still();
	}
	/** What a person's Stop does. */
	async stop(agent: string): Promise<void> {
		const aborted = (await this.harness.conversation(this.id(agent), ctx))!.abort(ctx);
		await this.still();
		await aborted;
	}
	/** The process dies and starts again: nothing in memory survives. */
	async crash(): Promise<World> {
		this.#timers = [];
		const log = [...this.machine.log];
		await this.harness.close(ctx);
		// What closing wrote is not there after a crash.
		this.machine.log = log;
		return World.open(this.machine);
	}
	async close(): Promise<void> { await this.harness.close(ctx); }

	/** What the ledger and its messages look like now. */
	async state() {
		return this.harness.commit(async (tx) => {
			const ledger = JSON.parse(JSON.stringify(await tx.doc(Ledger))) as { swarms: { [swarm: string]: Rows }; every: number; paused: boolean; told: number; more?: true };
			const inbox = JSON.stringify((await tx.doc(InboxDoc, ROOT_CONVERSATION_ID)).items);
			const queued = (text: string) => inbox.split(text).length - 1;
			const done = [];
			for (let cursor; ; ) {
				const page = await tx.scanTasks({ kind: WAKE, status: "terminal" }, 50, cursor);
				done.push(...page.items);
				if ((cursor = page.next) === undefined) break;
			}
			return {
				...ledger, clocks: (await live(tx, CLOCK)).length, wakes: done.length, waking: (await live(tx, WAKE)).length,
				unread: queued("Team status"), kept: queued("changed for you"),
				run: (await tx.doc(LiveDoc, ROOT_CONVERSATION_ID)).run?.taskId,
				stopped: (await tx.doc(LiveDoc, ROOT_CONVERSATION_ID)).runFailure?.reason === "aborted",
			};
		}, ctx);
	}
	/** Everything in an agent's conversation, which is what its next request shows it. */
	async #entries(agent: string) {
		const log = (await this.harness.conversation(this.id(agent), ctx))!;
		const found = [];
		for (let cursor; ; ) {
			const page = await log.entries({ order: "ascending" }, 200, cursor, ctx);
			found.push(...page.items);
			if ((cursor = page.next) === undefined) return found;
		}
	}
	/** All an agent was shown, and whether it answered the last of it. What a failed or stopped run left queued, the next one shows. */
	async shown(agent: string): Promise<{ text: string; answered: boolean }> {
		const messages = (await this.#entries(agent)).flatMap((entry) => entry.model ?? []);
		const kept = await this.harness.commit(async (tx) =>
			((await tx.doc(LiveDoc, this.id(agent))).runFailure !== undefined ? JSON.stringify((await tx.doc(InboxDoc, this.id(agent))).items) : ""), ctx);
		return { text: (JSON.stringify(messages) + kept).replaceAll("\\", ""), answered: messages.at(-1)?.role === "assistant" };
	}
	/** What the ledger said to an agent, in order. */
	async heard(agent: string): Promise<{ status: boolean; text: string }[]> {
		const found = await this.#entries(agent);
		return found.flatMap((entry) => {
			const author = inputAuthor(entry);
			if (author === undefined || author.kind === "person") return [];
			const text = (entry.model ?? []).map(({ content }) => (typeof content === "string" ? content : (content as { text?: string }[]).map((part) => part.text ?? "").join(""))).join("");
			return [{ status: author.kind === "plugin", text }];
		});
	}
}
