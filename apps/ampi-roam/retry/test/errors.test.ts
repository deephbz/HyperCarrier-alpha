// Which failures wait and try again. Detects: a retry of something that waiting cannot repair (it costs money and hides
// the cause), and a real network failure that leaves the agent stopped.
import assert from "node:assert/strict";
import { test } from "node:test";
import { passes } from "../errors.ts";
import { LASTING, PASSING } from "./failures.ts";

test("a dropped connection, a timeout and a provider's own trouble pass; nothing else does", () => {
	assert.deepEqual(PASSING.filter((detail) => !passes({ reason: "model_error", detail })), []);
	assert.deepEqual(LASTING.filter((detail) => passes({ reason: "model_error", detail })), []);
});

test("of the other ends only a request that a restart cut off passes, whatever the text says", () => {
	assert.equal(passes({ reason: "interrupted", detail: "The host stopped while the model was answering, on attempt 4" }), true);
	for (const reason of ["no_model", "aborted", "reset", "faulted", "orphaned", "restart_limit", "nothing_to_answer", "turn_limit"] as const)
		assert.equal(passes({ reason, detail: "Request timed out." }), false, reason);
	assert.equal(passes({ reason: "model_error" }), false);
});
