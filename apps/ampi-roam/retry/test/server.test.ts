// The retry on a real server with real session workers, and a provider on this machine that cuts the connection.
// The app runs as a copy whose minutes last a second. Detects: a session that stays stopped after a real connection
// error, a retry that needs an open page, and one that a plugin reload, a server restart or Pi Roam's own Stop breaks.
import assert from "node:assert/strict";
import { cp, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { BACKGROUND_CONTEXT as context, idOf, isChordError, sessionOf, ThingsList, until, withTicks } from "@earendil-works/pi-roam/v1";
import { makeThing, makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { AgentConversation, AgentKind, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { owner, person, testServer, thingsStore, within } from "@earendil-works/pi-roam/v1/testing";
import { Diagnostics } from "../../diagnostics/contract.ts";
import { RetryControl, RetrySwitch } from "../contract.ts";
import { ADDRESS, LocalProvider, MODEL } from "./provider/contract.ts";

const root = join(import.meta.dirname, "../..");
/** A copy of the app in which a minute lasts a second. */
async function quick() {
	const copy = join(await realpath(await mkdtemp(join(tmpdir(), "ampi-retry-"))), basename(root));
	await cp(root, copy, { recursive: true, filter: (path) => !["node_modules", "test"].includes(basename(path)) });
	await symlink(join(root, "node_modules"), join(copy, "node_modules"));
	const file = join(copy, "retry/contract.ts");
	const text = await readFile(file, "utf8");
	assert.ok(text.includes("MINUTE = 60_000"));
	await writeFile(file, text.replace("MINUTE = 60_000", "MINUTE = 1_000"));
	return copy;
}
/** A provider that answers, breaks off in the middle of an answer, or hangs up at once. It keeps what it was asked. */
async function provider() {
	const net = { state: "up" as "up" | "cuts" | "down", asked: [] as string[], answered: [] as string[], close: async () => {} };
	const say = (response: ServerResponse, delta: object, finish_reason: string | null = null) =>
		response.write(`data: ${JSON.stringify({ id: "x", object: "chat.completion.chunk", created: 1, model: "m", choices: [{ index: 0, delta, finish_reason }] })}\n\n`);
	const server = createServer(async (request, response) => {
		let body = "";
		for await (const part of request) body += part;
		net.asked.push(body);
		if (net.state === "down") return void request.socket.destroy();
		response.writeHead(200, { "content-type": "text/event-stream" });
		say(response, { role: "assistant", content: "Half an " });
		if (net.state === "cuts") return void setTimeout(() => request.socket.destroy(), 50);
		net.answered.push(body);
		say(response, { content: "answer" }, "stop");
		response.end("data: [DONE]\n\n");
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	process.env[ADDRESS] = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
	net.close = () => new Promise((resolve) => { server.close(() => resolve()); server.closeAllConnections(); });
	return net;
}

test("a cut connection: main goes on by itself, also past a reload and a restart and with no page open, but not after Stop", async (t) => {
	const plugin = await quick();
	t.after(() => rm(join(plugin, ".."), { recursive: true, force: true }));
	const net = await provider();
	t.after(net.close);
	let server = await testServer({ plugins: [plugin, join(import.meta.dirname, "provider")] }, context);
	t.after(() => server.close(context));
	const user = await owner(server, context);
	const pi = (await thingsStore(server.host, context)).pi;
	const by = { kind: "person", person: user.person } as const;
	const session = await server.host.root(async (ctx) => {
		const things = await ctx.get(Things, {});
		const { thing } = await makeThing(things, LocalProvider, { workspace: pi, name: "Local", input: {}, by }, ctx);
		const { workspace } = await makeWorkspace(things, SessionWorkspace, { workspace: pi, name: "Work", input: { model: { provider: thing, model: MODEL.id, thinking: "off" } }, by }, ctx);
		return sessionOf(workspace);
	}, context);

	/** Work with the page open. Afterwards nobody holds the session. */
	const page = <T>(work: (feed: any, diagnostics: any, ctx: any) => Promise<T>) => server.host.root(async (ctx) => {
		const list = await ctx.get(ThingsList, { workspace: session, kind: AgentKind.name, from: "here" });
		const [row] = (await until(list.list, ({ rows }) => rows.length > 0, within("agent", ctx))).rows;
		const agent = await ctx.get(AgentKind.contract, { workspace: session, thing: idOf(AgentKind, row!)! });
		const conversation = (await until(agent.main, (key) => key !== null, within("main", ctx)))!;
		return work(withTicks(await ctx.get(AgentConversation, { session, conversation }), "read", "send", "stop")!, withTicks(await ctx.get(Diagnostics, { session }), "read")!, ctx);
	}, context, { principal: user });
	const told = () => page(async (_feed, diagnostics, ctx) => (await diagnostics.report({}, ctx)).retry);
	/** Says `text` while the connection breaks, and comes back when main waits. */
	const fails = async (text: string) => {
		net.state = "cuts";
		await page((feed, _diagnostics, ctx) => feed.submit({ parts: [text], whenBusy: "followUp", requestId: text }, ctx));
		// Pi Roam's own attempts come first.
		while (net.asked.filter((body) => body.includes(text)).length < 4) await sleep(50);
		net.state = "down";
		let seen;
		while ((seen = await told()) === undefined) await sleep(50);
		assert.match(seen.text, /goes on by itself/);
	};
	/** The provider is back: main goes on, once, with the request once in what it reads and nothing said in between. */
	const wentOn = async (text: string) => {
		const users = JSON.parse(net.asked.at(-1)!).messages.filter(({ role }: { role: string }) => role === "user");
		const answered = () => net.answered.filter((body) => body.includes(text));
		net.state = "up";
		const end = Date.now() + 20_000;
		while (answered().length === 0 && Date.now() < end) await sleep(50);
		await sleep(3_000);
		assert.equal(answered().length, 1, `${text}: one run`);
		assert.equal(answered()[0]!.split(text).length, 2);
		assert.deepEqual(JSON.parse(answered()[0]!).messages.filter(({ role }: { role: string }) => role === "user"), users);
		assert.equal(await told(), undefined);
	};

	await t.test("nobody has the session open", async () => {
		await fails("first request");
		await wentOn("first request");
	});
	await t.test("the plugin is reloaded while it waits", async () => {
		await fails("second request");
		await writeFile(join(plugin, "retry/errors.ts"), `${await readFile(join(plugin, "retry/errors.ts"), "utf8")}\nexport const changed = 1;\n`);
		await server.apply(context);
		await wentOn("second request");
	});
	await t.test("the server stops while it waits, and nobody opens the session afterwards", async () => {
		await fails("third request");
		server = await server.restart(context);
		await wentOn("third request");
	});
	await t.test("Stop, though no run is there to stop", async () => {
		await fails("fourth request");
		await page((feed, _diagnostics, ctx) => feed.abort(ctx));
		const before = net.asked.length;
		net.state = "up";
		await sleep(5_000);
		assert.equal(net.asked.length, before);
		assert.equal(await told(), undefined);
	});
	await t.test("a person writes right after a Stop, and that run's failure is helped again", async () => {
		await fails("fifth request");
		await page((feed, _diagnostics, ctx) => feed.abort(ctx));
		await fails("sixth request");
		await wentOn("sixth request");
	});
	await t.test("the switch is the owner's, on by default, and kept", async () => {
		const guest = await person(server, { name: "Visitor" }, context);
		const get = async (principal: typeof user) => (await server.client(principal, context)).get(RetryControl, {}, context);
		await assert.rejects(get(guest), (error) => isChordError(error, "forbidden"));
		const on = () => server.host.root(async (ctx) => (await ctx.get(RetrySwitch, {})).on.value, context, { principal: user });
		assert.equal(await on(), true);
		await (await get(user)).turn({ on: false }, context);
		assert.equal(await on(), false);
		server = await server.restart(context);
		assert.equal(await on(), false);
	});
});
