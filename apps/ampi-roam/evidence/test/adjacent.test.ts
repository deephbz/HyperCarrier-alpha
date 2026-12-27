// The reader drops both directions on a grant change and never publishes a late speculative answer.
import assert from "node:assert/strict";
import test from "node:test";
import { Adjacent } from "../adjacent.ts";

test("at most one page each way, joining the running read and evicting its predecessor", async () => {
	const pages = new Adjacent<number>();
	pages.seed("newer", 17, 18);
	const first = pages.read("older", 4, async () => 3);
	assert.equal(pages.read("older", 4, async () => assert.fail("duplicate")), first);
	assert.equal(await first, 3);
	assert.equal(pages.at("older", 4)?.value, 3);
	await pages.read("older", 3, async () => 2);
	assert.equal(pages.at("older", 4), undefined);
	assert.equal(pages.at("older", 3)?.value, 2);
	assert.equal(pages.at("newer", 17)?.value, 18);
});

test("losing the grant clears both pages, aborts an in-flight read and rejects a late response", async () => {
	const pages = new Adjacent<string>();
	pages.seed("newer", 7, "new");
	let signal: AbortSignal | undefined;
	const pending = pages.read("older", 4, async (s) => { signal = s; return "old"; });
	pages.clear();
	assert.ok(signal?.aborted);
	assert.equal(await pending, undefined);
	assert.equal(pages.at("older", 4), undefined);
	assert.equal(pages.at("newer", 7), undefined);
	assert.equal(await pages.read("older", 4, async () => "fresh"), "fresh");
});
