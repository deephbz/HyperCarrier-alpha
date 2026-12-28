// A Grounds on a Pi of its own: agents keep it through their tools, the person answers, and nobody reaches past their
// part. Only the models are scripted.
import "../../../scripts/test/home.mjs";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as context, type Ctx, isChordError, type PiRoamPrincipal, type SessionId, sessionOf, until, uuidv7, withTicks } from "@earendil-works/pi-roam/v1";
import type { ModelId } from "@earendil-works/pi-roam/v1/providers";
import { callerKey, makeThing, makeWorkspace, SessionAccess, Things } from "@earendil-works/pi-roam/v1/server";
import { AgentConversation, AgentKind, SessionControl, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { callAnswer, owner, TEST_MODEL_PROVIDER, testModelProvider, testServer, within } from "@earendil-works/pi-roam/v1/testing";
import { AllGrounds } from "../all.ts";
import { type Entry, GroundsKind, type Item, type Meta, type Said } from "../contract.ts";

const HOME = resolve(import.meta.dirname, "..");
type Root = Ctx<PiRoamPrincipal>;
const code = (body: string) => callAnswer("codemode", { code: `const G = (name, args) => tools["hc__grounds__grounds__" + name](args); const no = async (work) => { try { await work(); return "taken"; } catch (error) { return String(error.message ?? error); } };\n${body}` });
const FIRST = `const fresh = await G("look", {});
const made = await G("change", { why: "The first plants", areas: [{ id: "stall", name: "Tea stall", row: 0, col: 0 }, { id: "play", name: "School play", row: 0, col: 1 }],
	items: [{ id: "heater", area: "stall", kind: "project", state: "go", title: "Winter corner", next: "Compare two heaters", source: "a talk" }, { id: "hall", area: "play", kind: "project", state: "oth", title: "The hall", source: "a letter" }] });
return { fresh, made, wrong: await no(() => G("change", { why: "x", items: [{ id: "heater", state: "you" }] })) };`;
const ASKING = `const seen = await G("look", {});
const asked = await G("publish", { lane: "stall", doing: "Comparing heaters", entries: [{ id: "which", kind: "choose", title: "Which heater?", item: "heater", suggest: "Gas", hard: "Before the frost", soft: "The colour", brief: "Both were tried.", by: "2030-01-20", time: "5 minutes", options: [{ name: "Gas", gain: "Warm at once", cost: "Smell" }, { name: "Electric", gain: "Quiet", cost: "A cable" }] }] });
return { seen, asked, other: await no(() => G("change", { why: "x", items: [{ id: "hall", state: "stop" }] })), erase: await no(() => G("forget", { ids: ["heater"], words: "x" })) };`;
const TAKEN = `const { inbox } = await G("look", {});
return { inbox, up: await G("change", { why: "The person chose gas", items: [{ id: "heater", next: "Order the gas heater" }], taken: [{ id: "stall/which", what: "Ordered today" }] }) };`;
const ERASE = `return G("forget", { ids: ["hall"], words: "forget the hall" });`;

test("agents keep it, the person decides, nobody passes their part", { timeout: 240_000 }, async (t) => {
	const server = await testServer({ plugins: [HOME, TEST_MODEL_PROVIDER], idleMs: 30_000 }, context);
	t.after(() => server.close(context));
	const ann = await owner(server, context), by = { kind: "person", person: ann.person } as const;
	const asServer = <T>(work: (root: Root) => Promise<T>) => server.host.root(work, within("server", context));
	const asAnn = <T>(work: (root: Root) => Promise<T>) => server.host.root(work, within("Ann", context), { principal: ann });

	const { pi, chief, keeper, stranger } = await asServer(async (root) => {
		const things = await root.get(Things, {}), pi = await things.pi({}, root);
		const session = async (name: string, script: Parameters<typeof testModelProvider>[1]["script"]) => {
			const provider = await testModelProvider(server, { workspace: pi, by: ann, name, script }, root);
			const { workspace } = await makeWorkspace(things, SessionWorkspace, { workspace: pi, name, input: { model: { provider, model: "faux-1" as ModelId, thinking: "off" } }, by }, root);
			return sessionOf(workspace);
		};
		return {
			pi,
			chief: await session("Chief", [code(FIRST), "Done 1", code(ERASE), "Done 2", "Done 3"]),
			keeper: await session("Keeper", [code(ASKING), "Done 1", code(TAKEN), "Done 2"]),
			stranger: await session("Stranger", [code(`return no(() => G("look", {}));`), "Done 1"]),
		};
	});
	const grounds = await asServer(async (root) => (await makeThing(await root.get(Things, {}), GroundsKind, { workspace: pi, name: "Grounds", input: { chief }, by }, root)).thing);
	const held = async (root: Root) => {
		const ref = await root.get(GroundsKind.contract, { workspace: pi, thing: grounds });
		await until(ref.state, () => ref.granted.has("write"), root);
		return withTicks(ref, "write")!;
	};
	const facts = <T>(key: string) => asAnn(async (root) => (await held(root)).facts.value[key] as T);
	const hand = <T>(key: string) => asAnn(async (root) => (await held(root)).hand.value[key] as T);

	/** Says something to a session's agent as Ann, or waits for what reached it; answers what its script returned. */
	const turn = async (session: SessionId, n: number, text?: string) => asAnn(async (root) => {
		const access = await root.get(SessionAccess, { session, callerKey: callerKey(ann) });
		const answer = await until(access.answer, (value) => value !== undefined, root);
		const agent = await root.get(AgentKind.contract, { workspace: session, thing: answer!.agentThing });
		const conversation = (await until(agent.main, (value) => value != null, root))!;
		const talk = withTicks(await root.get(AgentConversation, { session, conversation }), "read")!;
		if (text !== undefined) await asServer(async (own) => (await own.get(SessionControl, { session })).send({ text, requestId: uuidv7(), whenBusy: "followUp", author: { ...by, name: ann.name } }, own));
		for (;;) {
			const { items } = await talk.entries({ order: "ascending", limit: 100, minEntry: 1 as never }, root) as unknown as { items: { model?: { role: string; content: unknown }[] }[] };
			const all = items.flatMap((one) => one.model ?? []);
			if (all.some((one) => one.role === "assistant" && JSON.stringify(one.content).includes(`Done ${n}`))) {
				const result = all.filter((one) => one.role === "toolResult")[n - 1];
				return { result: JSON.stringify(result?.content ?? ""), prompt: JSON.stringify(all.filter((one) => one.role === "system")), input: JSON.stringify(all.filter((one) => one.role === "user").at(-1)?.content) };
			}
			await new Promise((done) => setTimeout(done, 100));
		}
	});

	await t.test("the chief plants, and hears what is wrong", async () => {
		const { result } = await turn(chief, 1, "Plant it.");
		assert.match(result, /items\[0\] heater state/, result);
		assert.equal((await facts<Item>("item:heater")).title, "Winter corner");
		assert.equal((await facts<Meta>("meta")).rev, 1);
	});

	await t.test("only who keeps something is told of it in the prompt", async () => {
		assert.match((await turn(chief, 1)).prompt, /This session keeps the person's Grounds/);
		assert.doesNotMatch((await turn(stranger, 1, "What does she have going?")).prompt, /This session keeps/);
	});

	await t.test("a session that keeps nothing reads nothing", async () => {
		assert.match((await turn(stranger, 1)).result, /keeps nothing here/);
		await asServer(() => server.host.root(async (root) => {
			const ref = await root.get(GroundsKind.contract, { workspace: stranger, thing: grounds });
			await until(ref.state, () => ref.granted.size > 0, root);
			for (const own of ["facts", "hand", "put", "send", "undo", "appoint", "past"] as const) assert.ok(!ref.granted.has(own), own);
			assert.equal(ref.facts, undefined);
			assert.equal(ref.hand, undefined);
		}, within("a stranger's agent", context), { principal: { kind: "worker", session: stranger } }));
	});

	await t.test("the person says who keeps a Field, and its Keeper asks", async () => {
		await asAnn(async (root) => (await held(root)).appoint({ lane: "stall", session: keeper }, root));
		const { result } = await turn(keeper, 1, "Look after the stall.");
		assert.ok(!result.includes("The hall"), result);
		assert.match(result, /another Field's/);
		assert.match(result, /only the chief erases/);
		assert.equal((await facts<Entry>("entry:stall/which")).title, "Which heater?");
		const [card] = await asAnn(async (root) => (await until((await root.get(AllGrounds, {})).all, (all) => all[0]?.asks.length === 1, root)));
		assert.deepEqual({ ...card, asks: card!.asks.map(({ id, by: day, starts }) => [id, day, starts]) }, { grounds, workspace: pi, title: "Grounds", sample: false, chief, asks: [["stall/which", "2030-01-20", "2030-01-13"]] });
	});

	await t.test("an answer reaches the Keeper once, and is taken up", async () => {
		const requestId = uuidv7();
		for (let again = 0; again < 2; again++) {
			const { to } = await asAnn(async (root) => (await held(root)).send({ requestId, what: { kind: "answer", entry: "stall/which", option: "Gas", words: "But <quiet> please" } }, root));
			assert.deepEqual(to, [keeper]);
		}
		const { result, input } = await turn(keeper, 2);
		assert.match(input, /<answer entry=.*stall\/which.*option=.*Gas.*But &lt;quiet&gt; please/);
		assert.match(result, /But <quiet> please/);
		assert.ok((await hand<Said>("said:stall/which")).sent);
		assert.equal((await hand<{ what: string }>("taken:stall/which")).what, "Ordered today");
		// A retry that comes late takes nothing away.
		await asAnn(async (root) => (await held(root)).send({ requestId, what: { kind: "answer", entry: "stall/which", option: "Gas", words: "But <quiet> please" } }, root));
		assert.equal((await hand<{ what: string }>("taken:stall/which")).what, "Ordered today");
		assert.equal((await asAnn(async (root) => (await held(root)).past({ item: "heater" }, root)) as unknown[][])[0]![2]!.valueOf().constructor, Object);
	});

	await t.test("the person writes their own keys only, all or nothing", async () => {
		const put = (changes: Record<string, unknown>) => asAnn(async (root) => (await held(root)).put({ changes }, root));
		await put({ "note:n1": { id: "n1", plant: "hall", title: "The hall", view: "Map", text: "Too cold", at: "x", sent: "forged" }, settings: { mask: false } });
		assert.equal((await hand<{ sent?: string }>("note:n1")).sent, undefined);
		for (const key of ["item:heater", "said:stall/which", "taken:x", "sent:x", "meta", "erased"]) await assert.rejects(put({ [key]: { text: "x", title: "x" }, "plan:p": { id: "p" } }), (error) => isChordError(error, "invalid"), key);
		assert.equal(await hand("plan:p"), undefined);
		// Sent, then other words: those did not go. Finished and sent, then taken back and sent: nothing is left of it.
		const send = (...keys: string[]) => asAnn(async (root) => (await held(root)).send({ requestId: uuidv7(), what: { kind: "notes", keys } }, root));
		const note = { id: "n2", plant: "heater", title: "Winter corner", view: "Map", text: "Louder", at: "x" };
		await put({ "note:n2": note, "done:heater": { at: "x" } });
		await send("note:n2", "done:heater");
		assert.ok((await hand<{ sent?: string }>("note:n2")).sent && (await hand<{ sent?: string }>("done:heater")).sent);
		await put({ "note:n2": { ...note, view: "Outline" } });
		assert.ok((await hand<{ sent?: string }>("note:n2")).sent);
		await put({ "note:n2": { ...note, text: "Quieter" }, "done:heater": { at: "y", back: true } });
		assert.equal((await hand<{ sent?: string }>("note:n2")).sent, undefined);
		await send("done:heater");
		assert.equal(await hand("done:heater"), undefined);
	});

	await t.test("a change is taken back", async () => {
		await asAnn(async (root) => (await held(root)).undo({ rev: 4 }, root));
		assert.equal((await facts<Item>("item:heater")).next, "Compare two heaters");
		await assert.rejects(asAnn(async (root) => (await held(root)).undo({ rev: 1 }, root)), (error) => isChordError(error, "invalid"));
	});

	await t.test("words stay when nobody can be reached", async () => {
		await asAnn(async (root) => (await held(root)).appoint({ lane: null, session: null }, root));
		await assert.rejects(asAnn(async (root) => (await held(root)).send({ requestId: uuidv7(), what: { kind: "dump", id: "d1", words: "More cups!" } }, root)), /Your words are kept/);
		assert.equal((await hand<{ text: string; sent?: string }>("sent:d1")).text, "More cups!");
		assert.equal((await hand<{ sent?: string }>("sent:d1")).sent, undefined);
		await asAnn(async (root) => (await held(root)).appoint({ lane: null, session: chief }, root));
		// Sent again from the box: once in the end, not twice.
		await asAnn(async (root) => (await held(root)).send({ requestId: uuidv7(), what: { kind: "dump", id: "d2", words: "More cups!" } }, root));
		assert.equal(await hand("sent:d1"), undefined);
		assert.ok((await hand<{ sent?: string }>("sent:d2")).sent);
	});

	await t.test("what is erased is in no version and no row", async () => {
		await turn(chief, 2, "Please forget the hall.");
		assert.equal(await facts("item:hall"), undefined);
		assert.equal(await hand("note:n1"), undefined);
		const at = join(server.dataDir, "grounds"), [folder] = readdirSync(at);
		const history = execFileSync("git", ["-C", join(at, folder!), "log", "-p", "--format=%an %s%n%b"], { encoding: "utf8" });
		assert.ok(!history.includes("The hall") && !history.includes("Too cold"));
		assert.match(history, /Winter corner/);
		// No row of the Pi's own store says it, but the script this test gave its model: older versions of the maps are gone too.
		const store = new DatabaseSync(join(server.dataDir, "server/store.sqlite"), { readOnly: true });
		const left = (store.prepare("select name from sqlite_master where type = 'table' and name not like '%test-model%'").all() as { name: string }[]).filter(({ name }) =>
			(store.prepare(`select * from "${name.replaceAll('"', '""')}"`).all() as Record<string, unknown>[]).some((row) => /The hall|Too cold/.test(Object.values(row).map((value) => (value instanceof Uint8Array ? Buffer.from(value).toString() : String(value))).join(" "))));
		store.close();
		assert.deepEqual(left.map(({ name }) => name), []);
	});

	await t.test("one that was kept elsewhere is brought in whole, only where nothing stands", async () => {
		const [facts, all] = await asAnn(async (root) => { const mine = await held(root); return [mine.facts.value, mine.hand.value]; });
		await assert.rejects(asAnn(async (root) => (await held(root)).bring({ facts, hand: all }, root)), /real things stand here/);
		const empty = await asServer(async (root) => (await makeThing(await root.get(Things, {}), GroundsKind, { workspace: keeper as never, name: "Grounds", input: {}, by }, root)).thing);
		await asAnn(async (root) => {
			const ref = await root.get(GroundsKind.contract, { workspace: keeper as never, thing: empty });
			await until(ref.state, () => ref.granted.has("write"), root);
			const own = withTicks(ref, "write")!;
			await assert.rejects(own.bring({ facts: { "item:x": { area: "none", title: "X", source: "y" } }, hand: { "odd:key": 1 } }, root), /no Field[\s\S]*odd:key/);
			await own.bring({ facts, hand: all }, root);
			const now = await until(own.facts, (value) => value["item:heater"] !== undefined, root);
			assert.equal((now["item:heater"] as Item).title, "Winter corner");
			assert.ok(own.hand.value["said:stall/which"]);
		});
	});

	await t.test("an example comes and goes, and never over real things", async () => {
		await assert.rejects(asAnn(async (root) => (await held(root)).start({ kind: "sample" }, root)), /real things stand here/);
		const empty = await asServer(async (root) => (await makeThing(await root.get(Things, {}), GroundsKind, { workspace: chief as never, name: "Grounds", input: {}, by }, root)).thing);
		await asAnn(async (root) => {
			const ref = await root.get(GroundsKind.contract, { workspace: chief as never, thing: empty });
			await until(ref.state, () => ref.granted.has("write"), root);
			const own = withTicks(ref, "write")!;
			// Nobody keeps this one: the words reach nobody, and are kept.
			await assert.rejects(own.send({ requestId: uuidv7(), what: { kind: "dump", id: "real", words: "MY REAL WORDS" } }, root), /kept/);
			await own.start({ kind: "sample" }, root);
			assert.equal((own.facts.value.meta as Meta).sample, true);
			assert.ok(Object.keys(own.facts.value).some((key) => key.startsWith("item:")));
			await own.start({ kind: "clear" }, root);
			await until(own.facts, (now) => Object.keys(now).join() === "meta", root);
			await own.bring({ facts: { "area:a": { name: "A", row: 0, col: 0 } }, hand: { "judge:x": { value: 1 } } }, root);
			await until(own.facts, (now) => now["area:a"] !== undefined, root);
			assert.equal((own.hand.value["sent:real"] as { text: string }).text, "MY REAL WORDS");
			assert.ok(own.hand.value["judge:x"]);
		});
	});
	assert.deepEqual(server.errors, []);
});
