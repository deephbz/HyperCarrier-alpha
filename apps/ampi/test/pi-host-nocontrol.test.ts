import "./bound.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { control } from "./pi-fixtures.ts";
import { setup } from "./pi-host-fixtures.ts";

// Plan D1 (narrowed after the product review): a Session without a live control socket keeps the operator's recovery
// actions through the carrier. Pi's own program status (OSC 7501) carries its activity and its dialogs. Only typed
// prompts depend on the keys rule (D3: the editor must read empty).

test("pi host: without a live control, a blocked Pi asks for the owner through the carrier, and Interrupt reaches its pane", async (t) => {
	const { f, browser } = await setup(t);
	// The control socket dies while its Pi lives: the descriptor stays, nothing answers on it.
	const ctl = await control(f, f.sessionA);
	const threads = browser.sub("devbox", { kind: "threads" });
	await browser.until<any>(threads, (v) => v.threads["pi:sess-a"]?.control === true);
	ctl.close();
	await browser.until<any>(threads, (v) => v.threads["pi:sess-a"] && !v.threads["pi:sess-a"].control && v.threads["pi:sess-a"].live);
	const status = (agent_status: string) => f.setState({ ...f.state, agents: f.state.agents.map((a: any) => (a.pane_id === "w1:p2" ? { ...a, agent_status, label: "Review lead" } : a)) });

	status("blocked");
	const blocked = await browser.until<any>(threads, (v) => v.threads["pi:sess-a"].attention?.length);
	assert.deepEqual(blocked.threads["pi:sess-a"].attention, [{ source: "carrier", reason: "needs input" }]);
	assert.equal(blocked.threads["pi:sess-a"].location.pane, "w1:p2", "the row keeps its pane");
	// Only the terminal answers a dialog, so the row names the target by the label the owner finds in the carrier.
	assert.equal(blocked.threads["pi:sess-a"].location.paneLabel, "Review lead");

	const stopped = await browser.req("devbox", "thread.abort", { threadId: "pi:sess-a" });
	assert.deepEqual([stopped.via, stopped.evidence], ["keys", "sent"]);
	assert.deepEqual(f.carrierCalls().filter((c) => c[0] === "keys"), [["keys", "w1:p2", "esc"]]);

	// The owner answered the dialog: the attention clears.
	status("working");
	await browser.until<any>(threads, (v) => !v.threads["pi:sess-a"].attention && v.threads["pi:sess-a"].activity === "streaming");
	// A typed prompt still waits for an empty editor; a blocked Pi refuses it outright.
	status("blocked");
	await browser.until<any>(threads, (v) => v.threads["pi:sess-a"].attention?.length);
	await assert.rejects(browser.req("devbox", "thread.submit", { threadId: "pi:sess-a", content: "hello", whenBusy: "steer" }), (e: any) => e.code === "agent_blocked");
	assert.equal(f.carrierCalls().filter((c) => c[0] === "type").length, 0, "nothing typed into the dialog");
});

test("pi host: without a live control, Close goes through the carrier", async (t) => {
	const { f, browser } = await setup(t);
	const threads = browser.sub("devbox", { kind: "threads" });
	await browser.until<any>(threads, (v) => v.threads["pi:sess-a"]?.location?.pane === "w1:p2" && !v.threads["pi:sess-a"].control);
	const closed = await browser.req("devbox", "thread.close", { threadId: "pi:sess-a" });
	assert.equal(closed.evidence, "closed");
	assert.deepEqual(f.carrierCalls().filter((c) => c[0] === "close"), [["close", "w1:p2"]]);
	await browser.until<any>(threads, (v) => !v.threads["pi:sess-a"]?.live);
});
