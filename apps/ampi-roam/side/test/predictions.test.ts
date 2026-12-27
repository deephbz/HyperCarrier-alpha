// Side-pane responses must not outlive a view, survive a lost grant, cross contexts, or shadow Refresh.
import assert from "node:assert/strict";
import test from "node:test";
import { Prediction } from "../predictions.ts";

test("one single-use prediction per area, exact grant, session and conversation", async () => {
	const cache = new Prediction<number>();
	const grant = {};
	const scope = { session: "A", conversation: "2", grant };
	const release = cache.start("left", scope, async () => 1);
	cache.start("left", scope, async () => 2);
	release(); // old cleanup cannot evict its successor
	assert.equal(cache.take("right", grant, "A", "2"), undefined);
	assert.equal(cache.take("left", {}, "A", "2"), undefined);
	assert.equal(cache.take("left", grant, "A", "1"), undefined);
	assert.equal(cache.take("left", grant, "B", "2"), undefined);
	assert.equal(await cache.take("left", grant, "A", "2"), 2);
	assert.equal(cache.take("left", grant, "A", "2"), undefined);
});

test("losing the grant aborts a prediction even during handoff", async () => {
	const cache = new Prediction<number>();
	const grant = {};
	const release = cache.start("area", { session: "A", grant }, async () => 1);
	const response = cache.take("area", grant, "A");
	assert.ok(response);
	release();
	assert.equal(await response, undefined);
	assert.equal(cache.take("area", grant, "A"), undefined);
});
