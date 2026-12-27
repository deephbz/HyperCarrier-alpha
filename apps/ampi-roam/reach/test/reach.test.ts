// Isolated Roam: independent proof of reach (agents read other sessions and exchange attributed messages).
// Real sessions, workers, Code Mode and Durable on one disposable server; only the models are scripted. Each scripted
// model runs one fixed interpreter that reads its session's plan file, so the test decides every tool call and compares
// each answer with entries the owner reads through the native AgentConversation contract.
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
	BACKGROUND_CONTEXT as ctx, type Ctx, idOf, type PiRoamPrincipal, RequestInbox, type SessionId, sessionOf, ThingsList,
	until, uuidv7, withTicks, Workspace,
} from "@earendil-works/pi-roam/v1";
import { type ConversationKey, inputAuthor } from "@earendil-works/pi-roam/v1/harness";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { AgentConversation, AgentKind, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	callAnswer, ids, owner, ROOT_CONVERSATION, TEST_MODEL_PROVIDER, testModelProvider, testServer, thingsStore, within,
} from "@earendil-works/pi-roam/v1/testing";
import type { ConversationView, EntryRecord } from "@earendil-works/pi-roam/v1/web";

// The published bounds, restated: a change to one is a contract change this proof must see.
const BYTES = 65_536, SENDS = 30, CLIP = { rarebit: 4000, log: 1000, tools: 1000 };
const MARK = /\n… \[clipped: showing (\d+) of (\d+) chars\]$/;
const DONE = "Turn finished";
type Root = Ctx<PiRoamPrincipal>;
type Op = { tool: string; args: unknown };
type Target = { session: SessionId; conversation: ConversationKey };
type Row = {
	entry: number; origin: string; kind: string; time: number | null; label: string; text: string; clipped: boolean;
	role?: string; author?: string; part?: "call" | "result"; tool?: string; callId?: string; error?: boolean;
};
type Read = { status: "ok"; session: string; conversation: string; view: string; rows: Row[]; scanned: number; more: boolean; before?: number; truncated: boolean; stop: string };
type Refusal = { status: "refused"; code: string; reason: string; retryAfterMs?: number };
type Sent = { status: "accepted" | "uncertain"; requestId: string; target: Target };
type Listed = { status: "ok"; truncated: boolean; sessions: { session: string; name: string; project: string | null; activity: string; main: string; workers: { name: string; conversation: string; run: string }[] }[] };

const first = (e: EntryRecord) => e.model?.[0];
const said = (e: EntryRecord) => {
	const message = first(e);
	if (!message || message.role === "system") return "";
	const content = message.content;
	return typeof content === "string" ? content : content.flatMap((p) => (p.type === "text" ? [p.text] : [])).join("\n\n");
};
const spoke = (e: EntryRecord) => ["user", "assistant", "toolResult"].includes(first(e)?.role ?? "");
const settled = (list: readonly EntryRecord[]) => {
	const last = list.findLast(spoke)?.model?.[0];
	return last?.role === "assistant" && last.stopReason === "stop";
};
const fromAgent = (list: readonly EntryRecord[], session: SessionId) =>
	list.flatMap((e) => { const author = inputAuthor(e); return author?.kind === "agent" && author.session === session ? [{ author, text: said(e), id: e.id }] : []; });
function refused(value: unknown, code: string) {
	const answer = value as Refusal;
	assert.equal(answer.status, "refused", JSON.stringify(value).slice(0, 300));
	assert.equal(answer.code, code);
	assert.ok(answer.reason.length > 20, "a refusal explains itself to the agent");
	return answer;
}
/** What every page owes its reader, checked on each real answer. */
function sound(value: unknown, target: Target, view: keyof typeof CLIP, limit: number) {
	const page = value as Read;
	assert.equal(page.status, "ok", JSON.stringify(value).slice(0, 300));
	assert.deepEqual([page.session, page.conversation, page.view], [target.session, target.conversation, view]);
	assert.ok(Buffer.byteLength(JSON.stringify(page.rows), "utf8") <= BYTES);
	assert.ok(page.rows.length <= limit);
	assert.equal(page.more, page.before !== undefined);
	assert.equal(page.truncated, page.stop === "bytes");
	const order = page.rows.map((row) => row.entry);
	assert.deepEqual(order, [...order].sort((a, b) => a - b));
	for (const row of page.rows) assert.equal(row.clipped, MARK.test(row.text), "flag and visible mark travel together");
	return page;
}

test("agents list, read and message other sessions; the owner manages nothing", { timeout: 240_000 }, async (t) => {
	const dir = await mkdtemp(join(tmpdir(), "reach-plan-"));
	t.after(() => rm(dir, { recursive: true, force: true }));
	let server = await testServer({ plugins: [import.meta.dirname + "/../..", TEST_MODEL_PROVIDER], idleMs: 30000 }, ctx);
	t.after(() => server.close(ctx));
	const admin = await owner(server, ctx);
	const pi = (await thingsStore(server.host, ctx)).pi;
	const asOwner = <T>(fn: (root: Root) => Promise<T>) => server.host.root(fn, ctx, { principal: admin });
	const plan = (name: string) => join(dir, `${name}.json`);

	/** A scripted model that runs its plan file's tool calls in order; `fail` throws, to write a failed tool row. */
	async function interpreter(name: string, turns: number) {
		await writeFile(plan(name), "[]");
		const code = `const file = await tools.bash({command: ${JSON.stringify(`cat ${JSON.stringify(plan(name))}`)}});
const ops = JSON.parse(file.output); const out = [];
for (const op of ops) { if (op.tool === "fail") throw new Error(String(op.args)); out.push(await tools[op.tool](op.args)); }
return out;`;
		const script = [...Array.from({ length: turns }, () => [callAnswer("codemode", { code }), DONE]).flat(), DONE];
		const provider = await testModelProvider(server, { workspace: pi, by: admin, name, script }, ctx);
		return { provider, model: ids.model("faux-1"), thinking: "off" } as const;
	}
	const session = (name: string, model: Awaited<ReturnType<typeof interpreter>> | null) => server.host.root(async (root) => {
		const made = await makeWorkspace(await root.get(Things, {}), SessionWorkspace,
			{ workspace: pi, name, input: { model }, by: { kind: "person", person: admin.person } }, root);
		return sessionOf(made.workspace);
	}, ctx);
	const reader = async (root: Root, target: Target) => {
		const held = withTicks(await root.get(AgentConversation, target), "read", "send");
		assert.ok(held);
		return held;
	};
	/** Every committed entry of a conversation as the owner reads it natively: the independent ground truth. */
	const truth = (target: Target) => asOwner(async (root) => {
		const read = await reader(root, target);
		const all: EntryRecord[] = [];
		for (let minEntry = 1; ; ) {
			const page = await read.entries({ order: "ascending", limit: 100, minEntry: minEntry as EntryRecord["id"] }, root);
			const items = page.items as EntryRecord[];
			all.push(...items);
			if (!page.more || !items.length) return all;
			minEntry = items.at(-1)!.id + 1;
		}
	});
	const wait = (target: Target, what: string, done: (list: readonly EntryRecord[]) => boolean) => asOwner(async (root) => {
		const read = await reader(root, target);
		await until(read.view, (view) => done((view as ConversationView | null)?.entries ?? []), within(what, root));
	});
	const submit = (target: Target, text: string) => asOwner(async (root) => {
		await (await reader(root, target)).submit({ parts: [text], requestId: uuidv7(), whenBusy: "followUp" }, root);
	});
	/** One owner-prompted turn of `name`'s main agent running `ops`; its tool answers, or the error text. */
	async function turn(name: string, at: SessionId, ops: Op[], options: { prompt?: string; fails?: boolean } = {}) {
		const target = { session: at, conversation: ROOT_CONVERSATION };
		await wait(target, `${name} idle`, (list) => !list.some(spoke) || settled(list));
		await writeFile(plan(name), JSON.stringify(ops));
		const prompt = `${options.prompt ?? "Go"} ${uuidv7()}`;
		await submit(target, prompt);
		const after = (list: readonly EntryRecord[]) => list.slice(list.findIndex((e) => said(e).includes(prompt)) + 1);
		await wait(target, `${name} turn`, (list) => list.some((e) => said(e).includes(prompt)) && settled(after(list)));
		await writeFile(plan(name), "[]");
		const result = after(await truth(target)).map(first).find((m) => m?.role === "toolResult");
		assert.ok(result?.role === "toolResult");
		const parts = result.content.flatMap((p) => (p.type === "text" ? [p.text] : []));
		assert.equal(result.isError, options.fails === true, parts.join("").slice(0, 2000));
		return options.fails ? [parts.join("")] : (JSON.parse(parts.at(-1)!) as unknown[]);
	}
	async function noOwnerWork() {
		await asOwner(async (root) => {
			const inbox = await root.get(RequestInbox, {});
			for (const closed of [false, true]) assert.deepEqual((await inbox.page({ closed, limit: 1 }, root)).rows, []);
		});
	}
	const tool = (name: "sessions" | "read" | "send", args: unknown): Op => ({ tool: `hc__ampi__reach__${name}`, args });
	const main = (at: SessionId): Target => ({ session: at, conversation: ROOT_CONVERSATION });

	const a = await session("Keeper A", await interpreter("a", 20));
	const b = await session("Keeper B", await interpreter("b", 80));
	const sup = await session("Super", await interpreter("super", 40));
	const ghost = await session("Imported copy", null);
	const reviewerModel = await interpreter("reviewer", 20); // a fork counts its inherited answers

	// Keeper A writes its own history: a tool result, a failed tool call, a long owner message, and one forked subagent
	// that itself reaches out (a registered subagent may call).
	await turn("a", a, [{ tool: "bash", args: { command: "echo alpha-evidence" } }], { prompt: "Collect evidence" });
	await turn("a", a, [{ tool: "fail", args: "manifest missing" }], { prompt: "Check the manifest", fails: true });
	const long = `Long brief ${"word ".repeat(1400)}end-of-brief`;
	await turn("a", a, [], { prompt: long });
	const fromReviewer = "Reviewer asks: is the archive signed?";
	await writeFile(plan("reviewer"), JSON.stringify([
		tool("sessions", {}), tool("read", { session: b, view: "log", limit: 5 }),
		tool("send", { session: b, text: fromReviewer, requestId: "reviewer-1", whenBusy: "steer" }),
	]));
	const [spawned] = await turn("a", a, [{ tool: "pi__subagents__tools__spawn", args: { name: "reviewer", task: "Review the archive", context: "fork", model: reviewerModel, wait: true } }]);
	assert.equal((spawned as { text?: string }).text, DONE, JSON.stringify(spawned));
	await writeFile(plan("reviewer"), "[]");
	const reviewer = await asOwner(async (root) => {
		const things = await root.get(ThingsList, { workspace: a, kind: AgentKind.name, from: "" });
		const [row] = (await until(things.list, (list) => list.rows.length > 0, within("agent", root))).rows;
		const agent = await root.get(AgentKind.contract, { workspace: a, thing: idOf(AgentKind, row!)! });
		const workers = (await until(agent.subagents, (list) => list.rows.length > 0, within("worker", root))).rows;
		assert.deepEqual(workers.map((w) => w.name), ["reviewer"]);
		return { session: a, conversation: workers[0]!.conversation };
	});
	const reviewerEntries = await truth(reviewer);
	const reviewerAnswers = JSON.parse(reviewerEntries.map(first).flatMap((m) => m?.role === "toolResult" ? [m.content.flatMap((p) => (p.type === "text" ? [p.text] : [])).at(-1)!] : []).at(-1)!) as unknown[];
	assert.deepEqual((reviewerAnswers[0] as Listed).sessions.map((s) => s.name).sort(), ["Keeper B", "Super"]);
	sound(reviewerAnswers[1], main(b), "log", 5);
	assert.equal((reviewerAnswers[2] as Sent).status, "accepted");
	await wait(main(b), "B hears reviewer", (list) => fromAgent(list, a).length > 0 && settled(list));
	assert.deepEqual(fromAgent(await truth(main(b)), a).map(({ author, text }) => [author.name, text.endsWith(`\n${fromReviewer}`)]),
		[["Keeper A · reviewer", true]], "a subagent's message names its session and itself");

	// Super lists and reads. Every row is compared with what the owner reads natively.
	const aEntries = await truth(main(a));
	const [listed, rarebit, log, tools, forkLog, clipped, whole] = await turn("super", sup, [
		tool("sessions", {}),
		tool("read", { session: a, view: "rarebit", limit: 100 }),
		tool("read", { session: a, view: "log", limit: 100 }),
		tool("read", { session: a, view: "tools", limit: 100 }),
		tool("read", { session: a, conversation: reviewer.conversation, view: "log", limit: 100 }),
		tool("read", { session: a, view: "log", limit: 100 }),
		tool("read", { session: a, view: "rarebit", limit: 1, before: aEntries.find((e) => said(e).includes("end-of-brief"))!.id + 1 }),
	]);
	const list = listed as Listed;
	assert.equal(list.status, "ok");
	assert.deepEqual(list.sessions.map((s) => s.name).sort(), ["Keeper A", "Keeper B"], "own and model-less sessions are not offered");
	const rowA = list.sessions.find((s) => s.session === a)!;
	assert.deepEqual([rowA.main, rowA.project, rowA.workers.map((w) => [w.name, w.conversation])], [ROOT_CONVERSATION, null, [["reviewer", reviewer.conversation]]]);
	assert.equal(typeof rowA.activity, "string");
	assert.deepEqual(list.sessions.find((s) => s.session === b)!.workers, []);

	assert.ok(aEntries.length <= 100);
	const logPage = sound(log, main(a), "log", 100);
	assert.deepEqual(logPage.rows.map((r) => [r.entry, r.origin, r.kind]), aEntries.map((e) => [e.id, String(e.conversationId), e.kind]));
	assert.deepEqual([logPage.more, logPage.stop], [false, "start"]);
	const byEntry = new Map(logPage.rows.map((r) => [r.entry, r]));
	for (const e of aEntries) {
		const message = first(e), row = byEntry.get(e.id)!;
		if (message?.role !== "assistant" && message?.role !== "toolResult" && !inputAuthor(e)) continue;
		const text = message?.role === "assistant" && message.content.some((p) => p.type === "toolCall") ? row.text : said(e);
		if (inputAuthor(e)) assert.ok(row.text.replace(MARK, "").length > 0 && said(e).includes(row.text.replace(MARK, "").slice(0, 200)));
		else assert.equal(row.text.replace(MARK, ""), text.slice(0, row.clipped ? Number(MARK.exec(row.text)![1]) : undefined));
		if (message?.role === "toolResult") assert.deepEqual([row.part, row.tool, row.callId, row.error], ["result", message.toolName, message.toolCallId, message.isError]);
	}
	const brief = logPage.rows.find((r) => r.text.includes("Long brief"))!;
	assert.equal(brief.clipped, true);
	assert.ok(Number(MARK.exec(brief.text)![1]) <= CLIP.log && !brief.text.includes("end-of-brief"));
	const wholeBrief = sound(whole, main(a), "rarebit", 1).rows;
	assert.equal(wholeBrief.length, 1);
	assert.deepEqual([wholeBrief[0]!.entry, wholeBrief[0]!.clipped, wholeBrief[0]!.role, wholeBrief[0]!.author], [brief.entry, false, "user", "person"]);
	assert.ok(wholeBrief[0]!.text.includes("end-of-brief"), "a small limit reads the row whole");
	assert.deepEqual((clipped as Read).rows, logPage.rows, "reading twice changes nothing in the target");

	const expectedTools = aEntries.flatMap((e): unknown[][] => {
		const message = first(e);
		if (message?.role === "toolResult") return [[e.id, "result", message.toolName, message.toolCallId, message.isError]];
		if (message?.role !== "assistant") return [];
		return message.content.flatMap((p) => (p.type === "toolCall" ? [[e.id, "call", p.name, p.id, undefined]] : []));
	});
	const toolRows = sound(tools, main(a), "tools", 100).rows;
	assert.deepEqual(toolRows.map((r) => [r.entry, r.part, r.tool, r.callId, r.error]), expectedTools);
	assert.deepEqual(toolRows.filter((r) => r.part === "result").map((r) => r.error), [false, true, false, false]);
	assert.ok(toolRows.find((r) => r.error)!.text.includes("manifest missing"));
	assert.ok(toolRows.filter((r) => r.part === "result")[0]!.text.includes("alpha-evidence"));
	assert.ok(toolRows.filter((r) => r.part === "call").every((r) => r.text.startsWith('{"code":')));

	const rare = sound(rarebit, main(a), "rarebit", 100).rows;
	const expectedRare = aEntries.filter((e) => {
		const message = first(e);
		return (message?.role === "assistant" && said(e).trim() !== "") || ["person", "agent"].includes(inputAuthor(e)?.kind ?? "");
	});
	assert.deepEqual(rare.map((r) => [r.entry, r.role]), expectedRare.map((e) => [e.id, inputAuthor(e)?.kind === "agent" ? "agent" : first(e)!.role]));
	assert.ok(rare.every((r) => r.part === undefined));

	const forkRows = sound(forkLog, reviewer, "log", 100).rows;
	assert.deepEqual(forkRows.map((r) => [r.entry, r.origin]), reviewerEntries.slice(-100).map((e) => [e.id, String(e.conversationId)]));
	const origins = new Set(forkRows.map((r) => r.origin));
	assert.deepEqual([...origins].sort(), [ROOT_CONVERSATION, reviewer.conversation].sort(), "a fork's inherited rows cite the conversation that wrote them");

	// Paging: three rows at a time down to the start, continued only with the returned cursor.
	const paged: Row[] = [];
	for (let before: number | undefined, guard = 0; ; guard++) {
		assert.ok(guard < 60);
		const [answer] = await turn("super", sup, [tool("read", { session: a, view: "log", limit: 3, ...(before && { before }) })]);
		const page = sound(answer, main(a), "log", 3);
		paged.unshift(...page.rows);
		if (!page.more) break;
		assert.equal(page.before, page.rows[0]!.entry);
		before = page.before;
		if (guard === 3) break; // four real pages prove continuation; the unit test proves the full walk
	}
	assert.deepEqual(paged.map((r) => r.entry), aEntries.slice(-paged.length).map((e) => e.id));
	assert.equal(paged.length, 12);

	// A page that would exceed the byte cap stops early and says so. Twenty 4,000-character owner messages to Keeper B.
	const bulk = Array.from({ length: 20 }, (_, i) => `Bulk ${i} ${"証".repeat(3990)}`);
	for (const text of bulk) {
		await submit(main(b), text);
		await wait(main(b), "B bulk", (list) => list.some((e) => said(e).includes(text.slice(0, 40))) && settled(list));
	}
	const [capped] = await turn("super", sup, [tool("read", { session: b, view: "rarebit", limit: 100 })]);
	const cap = sound(capped, main(b), "rarebit", 100);
	assert.deepEqual([cap.truncated, cap.stop, cap.more], [true, "bytes", true]);
	assert.ok(cap.rows.length > 0 && cap.before !== undefined);
	const [rest] = await turn("super", sup, [tool("read", { session: b, view: "rarebit", limit: 100, before: cap.before })]);
	const older = sound(rest, main(b), "rarebit", 100);
	assert.ok(older.rows.every((r) => r.entry < cap.rows[0]!.entry));
	assert.equal(older.rows.at(-1)!.entry, (await truth(main(b))).findLast((e) => e.id < cap.before! && (inputAuthor(e)?.kind === "person" || (first(e)?.role === "assistant" && said(e).trim() !== "")))!.id, "the cursor skips nothing");

	// Refusals are values the agent reads: own session, a session without a model, an unknown conversation.
	const refusals = await turn("super", sup, [
		tool("read", { session: sup, view: "log", limit: 5 }),
		tool("read", { session: ghost, view: "log", limit: 5 }),
		tool("send", { session: sup, text: "to myself", requestId: "self", whenBusy: "followUp" }),
		tool("send", { session: ghost, text: "to a copy", requestId: "ghost", whenBusy: "followUp" }),
		tool("read", { session: a, conversation: "999999", view: "log", limit: 5 }),
		tool("send", { session: a, conversation: "999999", text: "nowhere", requestId: "nowhere", whenBusy: "followUp" }),
	]);
	for (const answer of refusals.slice(0, 4)) refused(answer, "target");
	assert.equal((refusals[0] as Refusal).reason, (refusals[1] as Refusal).reason, "a refusal does not reveal why a target is unreachable");
	for (const answer of refusals.slice(4)) refused(answer, "conversation");
	const [invalid] = await turn("super", sup, [tool("read", { session: a, view: "log", limit: 101 })], { fails: true });
	assert.match(String(invalid), /limit|invalid|101|100/i);
	assert.deepEqual(await truth(main(ghost)), [], "nothing was placed in the model-less session");

	// Messages in both directions, each attributed to the sending session and conversation.
	const ask = "Super asks: what blocks the release?", reply = "Keeper A replies: the manifest is missing.";
	const [sent] = await turn("super", sup, [tool("send", { session: a, text: ask, requestId: "ask-1", whenBusy: "followUp" })]);
	assert.deepEqual(sent, { status: "accepted", requestId: "ask-1", target: main(a) });
	await wait(main(a), "A hears Super", (list) => fromAgent(list, sup).length > 0 && settled(list));
	const [replied] = await turn("a", a, [tool("send", { session: sup, text: reply, requestId: "ask-1", whenBusy: "steer" })]);
	assert.deepEqual(replied, { status: "accepted", requestId: "ask-1", target: main(sup) }, "request ids are scoped to their sender");
	await wait(main(sup), "Super hears A", (list) => fromAgent(list, a).length > 0 && settled(list));
	const titles = new Map([[sup, "Super"], [a, "Keeper A"], [b, "Keeper B"]]);
	const heard = async (target: Target, from: SessionId, text: string) => {
		const found = fromAgent(await truth(target), from).filter((input) => input.text.endsWith(`\n${text}`));
		for (const { author } of found) assert.deepEqual(author, { kind: "agent", session: from, name: `${titles.get(from)} · Main` });
		return found;
	};
	assert.equal((await heard(main(a), sup, ask)).length, 1);
	assert.equal((await heard(main(sup), a, reply)).length, 1);
	const header = (await heard(main(a), sup, ask))[0]!.text.split("\n").at(-2)!;
	assert.ok(header.includes(sup) && header.includes("ask-1") && header.includes("hc__ampi__reach__send"), "the placed text names the sender's endpoint and request");
	// Super can read its own message in the target's log, attributed as an agent input.
	const [seen] = await turn("super", sup, [tool("read", { session: a, view: "log", limit: 100 })]);
	const mine = sound(seen, main(a), "log", 100).rows.filter((r) => r.text.includes(ask));
	assert.deepEqual(mine.map((r) => [r.role, r.author, r.label]), [["agent", "agent", "Super · Main · agent"]]);
	// The same message is part of what was said to A: rarebit shows it under the agent role, not as a person's.
	const [told] = await turn("super", sup, [tool("read", { session: a, view: "rarebit", limit: 100 })]);
	assert.deepEqual(sound(told, main(a), "rarebit", 100).rows.filter((r) => r.text.includes(ask)).map((r) => [r.role, r.author]), [["agent", "agent"]]);

	// The same request id after a server restart places nothing new; changed content under it is refused.
	server = await server.restart(ctx);
	const retried = await turn("super", sup, [
		tool("send", { session: a, text: ask, requestId: "ask-1", whenBusy: "followUp" }),
		tool("send", { session: a, text: ask, requestId: "ask-1", whenBusy: "followUp" }),
		tool("send", { session: a, text: `${ask} (changed)`, requestId: "ask-1", whenBusy: "followUp" }),
	]);
	assert.deepEqual(retried.slice(0, 2), [sent, sent]);
	refused(retried[2], "request");
	const control = "Super adds: thank you.";
	const [fresh] = await turn("super", sup, [tool("send", { session: a, text: control, requestId: "ask-2", whenBusy: "followUp" })]);
	assert.equal((fresh as Sent).status, "accepted");
	// The control message arrives after the retries, so its arrival bounds what the retries could have placed.
	await wait(main(a), "A hears control", (list) => fromAgent(list, sup).some((input) => input.text.endsWith(control)) && settled(list));
	assert.equal((await heard(main(a), sup, ask)).length, 1, "one input for one request id, across retries and a restart");
	assert.equal(fromAgent(await truth(main(a)), sup).length, 2);

	// Rate bound, per directed pair: the 31st new send from Super to Keeper B is refused; other routes stay open.
	const burst = await turn("super", sup, [
		...Array.from({ length: SENDS + 1 }, (_, i) => tool("send", { session: b, text: `Burst ${i}`, requestId: `burst-${i}`, whenBusy: "followUp" })),
		tool("send", { session: b, text: "Burst 0", requestId: "burst-0", whenBusy: "followUp" }),
		tool("send", { session: a, text: "Other route", requestId: "other", whenBusy: "followUp" }),
	]);
	assert.deepEqual(burst.slice(0, SENDS).map((r) => (r as Sent).status), Array(SENDS).fill("accepted"));
	const limited = refused(burst[SENDS], "rate");
	assert.ok(limited.retryAfterMs! > 0 && limited.retryAfterMs! <= 600_000);
	assert.match(limited.reason, /30/);
	assert.equal((burst[SENDS + 1] as Sent).status, "accepted", "a retry of a placed request is answered, not counted");
	assert.equal((burst[SENDS + 2] as Sent).status, "accepted");
	await wait(main(b), "B hears burst", (list) => list.some((e) => said(e).endsWith(`\nBurst ${SENDS - 1}`)) && settled(list));
	const [back] = await turn("b", b, [tool("send", { session: sup, text: "Keeper B replies", requestId: "back", whenBusy: "followUp" })]);
	assert.equal((back as Sent).status, "accepted", "the bound is directional");
	const inB = fromAgent(await truth(main(b)), sup);
	assert.equal(inB.length, SENDS);
	assert.deepEqual(inB.map((input) => input.text.split("\n").at(-1)), Array.from({ length: SENDS }, (_, i) => `Burst ${i}`));

	// An ended session is refused like any other unreachable target and leaves the list.
	await wait(main(b), "B idle", settled);
	const before = (await truth(main(b))).length;
	await asOwner(async (root) => {
		const top = withTicks(await root.get(Workspace, { workspace: pi }), "move");
		assert.ok(top);
		await top.archiveWorkspace({ workspace: b, archived: true }, root);
	});
	const ended = await turn("super", sup, [
		tool("read", { session: b, view: "log", limit: 5 }),
		tool("send", { session: b, text: "After the end", requestId: "ended", whenBusy: "followUp" }),
		tool("send", { session: b, text: "Burst 1", requestId: "burst-1", whenBusy: "followUp" }),
		tool("sessions", {}),
	]);
	for (const answer of ended.slice(0, 3)) refused(answer, "target");
	assert.deepEqual((ended[3] as Listed).sessions.map((s) => s.name), ["Keeper A"]);
	await asOwner(async (root) => {
		await withTicks(await root.get(Workspace, { workspace: pi }), "move")!.archiveWorkspace({ workspace: b, archived: false }, root);
	});
	assert.equal((await truth(main(b))).length, before, "nothing reached the ended session");

	await noOwnerWork();
	assert.deepEqual(server.errors, []);
});
