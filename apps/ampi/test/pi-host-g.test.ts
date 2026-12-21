import "./bound.ts";
import assert from "node:assert/strict";
import { appendFileSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { PI_VIEWS } from "../src/pi/views/index.ts";
import { PiHost } from "../src/pi/host.ts";
import { line, openHub, passes, user, setup, testView, whenFiles } from "./pi-host-fixtures.ts";
import { stopFixture } from "./pi-fixtures.ts";
// Split from pi-host-e.test.ts: the cold Session row, agent placement, the #hostInputs boundary and Session roles.

test("pi host: a cold Session's row shows while its thread is open and for a grace after it closes, then leaves with a mark", async (t) => {
	const audit = PiHost.AUDIT_MS, grace = PiHost.OPEN_GRACE_MS;
	PiHost.AUDIT_MS = 150;
	PiHost.OPEN_GRACE_MS = 3000;
	t.after(() => void Object.assign(PiHost, { AUDIT_MS: audit, OPEN_GRACE_MS: grace }));
	const missed: string[] = [];
	t.mock.method(console, "error", (...args: unknown[]) => { if (String(args[0]).includes("hostKey missed")) missed.push(String(args[0])); });
	// Eviction keeps the copy, so only an open or recently closed view keeps the cold row listed.
	const { WorkingSet } = await import("../src/pi/working-set.ts");
	const forget = t.mock.method(WorkingSet.prototype, "forget", async () => false);
	const { f, hub, browser } = await setup(t, { recentMs: 3650 * 86_400_000, agent: { recentMs: 1000 } });
	const threads = browser.sub("devbox", { kind: "threads" });
	await browser.until<any>(threads, (v) => v.threads["pi:sess-a"] && v.threads["pi:sess-b"]?.live);
	f.setState({ ...f.state, agents: f.state.agents.filter((a: any) => a.pane_id !== "w1:p1") });
	await browser.until<any>(threads, (v) => v.threads["pi:sess-b"] && !v.threads["pi:sess-b"].live);
	// sess-b goes cold: past the retention edge, with no pane.
	const host = [...hub.links.values()].find((l) => l instanceof PiHost)!;
	host.config.recentMs = 60_000;
	await browser.until<any>(threads, (v) => v.threads["pi:sess-a"] && !v.threads["pi:sess-b"]);
	const open = () => browser.sub("devbox", { kind: "thread", threadId: "pi:sess-b" });
	const close = (sid: number) => browser.ws.send(JSON.stringify({ t: "unsub", sid }));
	const first = open();
	await browser.until<any>(threads, (v) => v.threads["pi:sess-b"]);
	// Leaving the Session keeps its row under the pointer; reopening it inside the grace changes nothing.
	close(first);
	await new Promise((r) => setTimeout(r, 400));
	const n = browser.seq.get(threads);
	assert.ok((browser.values.get(threads) as any).threads["pi:sess-b"], "the row stays after its view closes");
	const again = open();
	await new Promise((r) => setTimeout(r, 400));
	assert.equal(browser.seq.get(threads), n, "a reopen inside the grace publishes nothing");
	close(again);
	forget.mock.resetCalls();
	await new Promise((r) => setTimeout(r, 1000));
	assert.equal(forget.mock.callCount(), 0, "a copy inside the grace is not evicted");
	assert.ok((browser.values.get(threads) as any).threads["pi:sess-b"]);
	// The grace ends at a marking tick (a frame or the audit), so the row leaves with a mark.
	await browser.until<any>(threads, (v) => v.threads["pi:sess-a"] && !v.threads["pi:sess-b"]);
	await new Promise((r) => setTimeout(r, 400));
	assert.deepEqual(missed, []);
});

test("pi host: the first agent listed for a Session file places it, as before the path index", async (t) => {
	const { f, browser } = await setup(t);
	// The agent lists targets in the carrier's layout order: the copy comes after w1:p1 in the same window.
	const second = { ...f.state.agents.find((a: any) => a.pane_id === "w1:p1"), pane_id: "w1:p9" };
	f.setState({ ...f.state, agents: [...f.state.agents, second] });
	const threads = browser.sub("devbox", { kind: "threads" });
	const v = await browser.until<any>(threads, (v) => v.threads["pi:sess-b"]?.location && v.layout.workspaces.some((w: any) => w.tabs.some((x: any) => x.panes.includes("w1:p9"))));
	assert.equal(v.threads["pi:sess-b"].location.pane, "w1:p1");
});

test("pi host: Session projections read host state only through #hostInputs", () => {
	const source = readFileSync(new URL("../src/pi/host.ts", import.meta.url), "utf8");
	const body = (name: string) => {
		const start = source.search(new RegExp(`\\n\\s*${name}\\(`));
		assert.ok(start > 0, name);
		const end = source.indexOf("\n\t}\n", start), alt = source.indexOf("\n }\n", start);
		return source.slice(start, Math.min(...[end, alt].filter((i) => i > 0)));
	};
	// Host-level frame state; #isLive is #hostInputs' agent.live and #queuedItems its queued rows.
	const frameState = /this\.#(agents|agentsByPath|agentFor|teams|teamsFrame|layout|limits|livenessKnown|panes|queued)\b/g;
	for (const name of ["#summary", "#viewSession", "#threadValue"]) assert.deepEqual(body(name).match(frameState), null, `${name} reads host state outside #hostInputs`);
});

test("pi host: Session roles count as read after the first teams frame, and at once when Teams are off (failure: Worker Sessions auto-built before their role arrived, or waited when no frame can come)", async (t) => {
	PI_VIEWS.push(testView("roles", (ctx, topic) => ({ known: ctx.rolesKnown?.() ?? null, frame: Boolean(ctx.teamsFrame()), count: ctx.session(String(topic.threadId))?.data.count ?? 0 })));
	t.after(() => void PI_VIEWS.splice(PI_VIEWS.findIndex((v) => v.name === "roles"), 1));
	// A Pi Team Bright read that answers only when the test opens its gate, so "before the first frame" is not a race.
	const dir = mkdtempSync(join(tmpdir(), "ampi-roles-")), gate = join(dir, "open"), ptb = join(dir, "ptb.mjs");
	writeFileSync(ptb, `import { existsSync } from "node:fs";\nexport async function readObservationSnapshot() { while (!existsSync(${JSON.stringify(gate)})) await new Promise((r) => setTimeout(r, 20)); return { schema: "none" }; }\n`);
	const { f, browser } = await setup(t, { agent: { teams: true, ptbObservation: ptb } });
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	await browser.until<any>(browser.sub("devbox", { kind: "threads" }), (v) => v.threads["pi:sess-a"]);
	const roles = browser.sub("devbox", { kind: "view", view: "roles", threadId: "pi:sess-a" });
	assert.deepEqual(await browser.until<any>(roles, (v) => v.count === 3), { known: false, frame: false, count: 3 }, "no frame yet: roles unknown");
	writeFileSync(gate, "");
	await new Promise((r) => setTimeout(r, 2500));
	appendFileSync(f.sessionA, user("u2", "r1", 4, "more"));
	assert.deepEqual(await browser.until<any>(roles, (v) => v.count === 4), { known: true, frame: true, count: 4 }, "a teams frame, here a failed read, makes roles known");

	const off = await setup(t);
	await off.browser.until<any>(off.browser.sub("devbox", { kind: "threads" }), (v) => v.threads["pi:sess-a"]);
	assert.deepEqual(await off.browser.until<any>(off.browser.sub("devbox", { kind: "view", view: "roles", threadId: "pi:sess-a" }), (v) => v.count === 3), { known: true, frame: false, count: 3 }, "Teams off: roles known with no frame");
});

test("pi host: one Session file under two paths gives one row, owned by the live copy (failure: a hub whose agent dir links `sessions` listed a live Session not live)", async (t) => {
	// An agent-dir overlay that links `sessions`: the recent-file scan sees each file through
	// the link, while the pane names its real path.
	const overlay = mkdtempSync(join(tmpdir(), "ampi-overlay-"));
	writeFileSync(join(overlay, "settings.json"), JSON.stringify({ ampi_arc: { auto: false } }));
	t.after(async () => { await stopFixture({ agentDir: overlay }); rmSync(overlay, { recursive: true, force: true }); });
	const { f, browser } = await setup(t, { agent: { agentDir: overlay } });
	symlinkSync(join(f.agentDir, "sessions"), join(overlay, "sessions"));
	const threads = browser.sub("devbox", { kind: "threads" });
	await browser.until<any>(threads, (v) => v.threads["pi:sess-a"]?.location?.pane === "w1:p2");
	// Let the scan reach the file through the link, then add a message of now, so that every copy of the file derives
	// again and stays recent: a copy outside the retention window is evicted, which hid the duplicate.
	await passes(f);
	const now = new Date();
	appendFileSync(f.sessionA, line({ type: "message", id: "u2", parentId: "r1", timestamp: now.toISOString(), message: { role: "user", content: [{ type: "text", text: "through the link" }], timestamp: now.getTime() } }));
	await browser.until<any>(threads, (v) => v.threads["pi:sess-a"]?.preview === "through the link");
	// The index write that holds the new bytes also holds every copy registered before them, the link's included.
	const cache = join(f.dir, "cache"), saved = () => JSON.parse(readFileSync(join(cache, readdirSync(cache)[0]!, "index.json"), "utf8"));
	await whenFiles(cache, () => saved()[f.sessionA]?.offset === statSync(f.sessionA).size, "the index holds the new bytes");
	await passes(f);
	const row = (await browser.until<any>(threads, (v) => v.threads["pi:sess-a"])).threads["pi:sess-a"];
	assert.deepEqual([row.live, row.location?.pane], [true, "w1:p2"], "the live pane's copy owns the row");
	// Session paths are compared by realpath: the file is copied once, under the first path seen.
	const index = saved();
	assert.deepEqual(Object.keys(index).filter((p) => p.endsWith("a.jsonl")), [f.sessionA]);
});

test("pi host: a restart on an index that copied one Session file under two paths keeps one copy, owned by the live pane, and never the less complete one (failure: Timeline, Team and Rarebit read both copies, the row went to the copy that derived last, or a gone file lost its longer copy or its views)", async (t) => {
	const first = await setup(t), { f } = first;
	await first.browser.until<any>(first.browser.sub("devbox", { kind: "threads" }), (v) => v.threads["pi:sess-a"]?.location?.pane === "w1:p2");
	// Recent bytes: both copies stay in the retained window, so only the duplicate rule can drop one.
	const recent = line({ type: "message", id: "u2", parentId: "r1", timestamp: new Date().toISOString(), message: { role: "user", content: [{ type: "text", text: "recent" }], timestamp: Date.now() } });
	appendFileSync(f.sessionA, recent);
	// Sessions whose file and directory are gone by the restart; their copies are their only record. c: both copies
	// equal. d: the canonical copy is shorter. e: the canonical copy is empty and has no saved head, so it never has a Session identity.
	const goneDir = join(f.agentDir, "sessions", "gone"), gone = (n: string) => join(goneDir, `${n}.jsonl`);
	const header = (id: string) => line({ type: "session", version: 3, id, timestamp: new Date().toISOString(), cwd: "/work" });
	mkdirSync(goneDir);
	for (const n of ["c", "d", "e"]) writeFileSync(gone(n), header(`sess-${n}`) + recent);
	const cache = join(f.dir, "cache"), dir = () => join(cache, readdirSync(cache)[0]!), indexFile = () => join(dir(), "index.json");
	const copied = () => existsSync(indexFile()) && JSON.parse(readFileSync(indexFile(), "utf8"));
	const files = [f.sessionA, gone("c"), gone("d"), gone("e")], full = () => files.every((p) => copied()?.[p]?.offset === statSync(p).size);
	await whenFiles(cache, full, "the copies hold the recent bytes");
	first.browser.ws.close(); await first.hub.close();
	// An older agent copied each file again through an overlay that links `sessions`. That copy is listed last, so it
	// derives last, and its spelling is not the live pane's.
	const overlay = mkdtempSync(join(tmpdir(), "ampi-overlay-"));
	t.after(() => rmSync(overlay, { recursive: true, force: true }));
	symlinkSync(join(f.agentDir, "sessions"), join(overlay, "sessions"));
	const aliasOf = (p: string) => join(overlay, "sessions", relative(join(f.agentDir, "sessions"), p));
	const index = JSON.parse(readFileSync(indexFile(), "utf8"));
	for (const p of files) {
		const real = index[p];
		copyFileSync(join(dir(), real.file), join(dir(), `alias-${real.file}`));
		index[aliasOf(p)] = { ...real, file: `alias-${real.file}`, lastKnownLive: false };
	}
	writeFileSync(join(dir(), index[gone("d")].file), header("sess-d"));
	writeFileSync(join(dir(), index[gone("e")].file), "");
	const db = new DatabaseSync(join(dir(), "working-set.sqlite"));
	db.prepare("DELETE FROM sessions WHERE path=?").run(gone("e")); db.close();
	writeFileSync(indexFile(), JSON.stringify(index));
	rmSync(goneDir, { recursive: true });
	// A view's evict drops per-Session state (Rarebit deletes its side files): it runs only when no copy is left.
	const evicted: string[] = [];
	PI_VIEWS.push({ ...testView("evicts", () => null), evict: (_ctx, id) => void evicted.push(id) });
	t.after(() => void PI_VIEWS.splice(PI_VIEWS.findIndex((v) => v.name === "evicts"), 1));

	const { browser } = await openHub(t, f);
	const threads = browser.sub("devbox", { kind: "threads" });
	await browser.until<any>(threads, (v) => v.threads["pi:sess-a"]?.live && v.threads["pi:sess-a"].location?.pane === "w1:p2");
	// The agent names the second spellings aliases, and the hub drops the copies that the canonical copy covers.
	const keys = (p: string) => Object.keys(JSON.parse(readFileSync(indexFile(), "utf8"))).filter((k) => k === p || k === aliasOf(p));
	await whenFiles(cache, () => keys(f.sessionA).length === 1 && keys(gone("c")).length === 1, "the covered aliases leave");
	await passes(f);
	assert.deepEqual([keys(f.sessionA), keys(gone("c"))], [[f.sessionA], [gone("c")]], "one copy per Session file, present or gone");
	const after = JSON.parse(readFileSync(indexFile(), "utf8"));
	// d: a gone file keeps its longer copy. e: and its copy while the canonical copy has no Session. Views: no view lost a
	// Session that still has a copy.
	assert.deepEqual({ d: after[aliasOf(gone("d"))]?.offset, e: Boolean(after[aliasOf(gone("e"))]), evicted }, { d: index[gone("d")].offset, e: true, evicted: [] }, "the alias guard keeps the more complete copy and the views");
	const lanes = await browser.until<any>(browser.sub("devbox", { kind: "view", view: "cos.timeline" }), (v) => v.sessions.some((s: any) => s.threadId === "pi:sess-a"));
	for (const id of ["pi:sess-a", "pi:sess-c"]) assert.equal(lanes.sessions.filter((s: any) => s.threadId === id).length, 1, `one Timeline lane for ${id}`);
	const row = (await browser.until<any>(threads, (v) => v.threads["pi:sess-a"])).threads["pi:sess-a"];
	assert.deepEqual([row.live, row.location?.pane], [true, "w1:p2"], "the live pane's copy owns the row");
});

test("pi host: two files that carry one Session ID give one row, owned by the live copy (failure: a copied Session file that derived last took the live Session's row)", async (t) => {
	const { f, browser } = await setup(t);
	const threads = browser.sub("devbox", { kind: "threads" });
	await browser.until<any>(threads, (v) => v.threads["pi:sess-a"]?.location?.pane === "w1:p2");
	// A copy of the live Session's file, with recent bytes: no pane names it, and it registers and derives last.
	const copied = join(dirname(f.sessionA), "a-copy.jsonl");
	writeFileSync(copied, readFileSync(f.sessionA, "utf8") + line({ type: "message", id: "u2", parentId: "r1", timestamp: new Date().toISOString(), message: { role: "user", content: [{ type: "text", text: "in the copy" }], timestamp: Date.now() } }));
	const cache = join(f.dir, "cache"), indexFile = () => join(cache, readdirSync(cache)[0]!, "index.json");
	await whenFiles(cache, () => JSON.parse(readFileSync(indexFile(), "utf8"))[copied]?.offset === statSync(copied).size, "the copied file has its own copy");
	await passes(f);
	const row = (await browser.until<any>(threads, (v) => v.threads["pi:sess-a"])).threads["pi:sess-a"];
	assert.deepEqual([row.live, row.location?.pane], [true, "w1:p2"], "the live pane's copy owns the row");
	// The pane goes; the old copy expires and leaves, and hands the row and the Session's reads to the copied file's copy.
	f.setState({ ...f.state, agents: f.state.agents.filter((a: any) => a.agent_session?.value !== f.sessionA) });
	await whenFiles(cache, () => !JSON.parse(readFileSync(indexFile(), "utf8"))[f.sessionA], "the expired copy left");
	assert.equal(JSON.parse(readFileSync(indexFile(), "utf8"))[f.sessionA], undefined, "the expired copy left");
	assert.equal((await browser.until<any>(threads, (v) => v.threads["pi:sess-a"]?.preview === "in the copy")).threads["pi:sess-a"].live, false);
	assert.equal((await browser.req("devbox", "thread.history", { threadId: "pi:sess-a" })).entries.length, 4, "the copied file's copy serves the Session");
});
