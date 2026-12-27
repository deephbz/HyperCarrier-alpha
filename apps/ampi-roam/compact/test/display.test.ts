// Pure projections of native policy, live retries and committed evidence.
import assert from "node:assert/strict";
import test from "node:test";
import type { LiveState } from "@earendil-works/pi-roam/v1/web";
import { display, gauge, progress } from "../display.ts";

test("threshold boundaries are strict, not a prediction that generation will block", () => {
	const policy = {
		enabled: true,
		window: 100000,
		reserveTokens: 10000,
		backgroundTokens: 5000,
		estimated: 90000,
		through: 31,
	};
	const result = display(undefined, policy);
	assert.equal(result.label, "Context · Auto on");
	assert.match(result.lines.join(" "), /Background above 85,000 · blocking above 90,000 tokens/);
	assert.match(result.lines.join(" "), /through #31/);
	assert.match(display(undefined, { ...policy, backgroundTokens: 0 }).lines.join(" "), /Background off/);
	assert.doesNotMatch(display(undefined, { ...policy, enabled: false }).lines.join(" "), /above|Auto on/);
	assert.equal(display(undefined, {}).label, "Context · Auto unknown");
	assert.doesNotMatch(display(undefined, { enabled: true }).lines.join(" "), /above|Last summary/);
});

test("current task takes precedence, retained failure is independent, no diagnostic text escapes", () => {
	const error = "synthetic private diagnostic";
	const live = {
		compactions: [
			{ taskId: 6, trigger: "manual", blocking: false, attempt: 1 },
			{ taskId: 7, trigger: "overflow", blocking: true, attempt: 2, retry: { from: 0, at: 2000, error } },
		],
		compactionFailure: { taskId: 5, trigger: "threshold", error },
	} as LiveState;
	const result = display(live, { last: { entry: 27, firstKept: 21, reason: "manual" } });
	assert.match(result.label, /Compacting · blocking · retry/);
	assert.match(result.tasks[0]!, /manual · nonblocking/);
	assert.match(result.tasks[1]!, /overflow · blocking generation · attempt 2/);
	assert.match(result.retained!, /threshold/);
	assert.match(result.last!, /Last summary #27.*first kept #21/);
	assert.ok(!JSON.stringify(result).includes(error));
	assert.equal(display({ ...live, compactions: [] }).label, "Compaction failed");
});

test("committed gauge distinguishes absent estimates from zero and clamps only the fill", () => {
	const policy = { enabled: true, window: 200000, reserveTokens: 20000, backgroundTokens: 10000 };
	assert.equal(gauge(policy), undefined);
	assert.equal(gauge({ estimated: 100 }), undefined);
	assert.equal(gauge({ ...policy, estimated: 0 })?.label, "0%");
	const meter = gauge({ ...policy, estimated: 74000 })!;
	assert.equal(meter.label, "37%");
	assert.equal(meter.amount, "≈74k / 200k");
	assert.equal(meter.background, 85);
	assert.equal(meter.blocking, 90);
	assert.match(
		meter.description,
		/74,000 of 200,000 tokens.*background above 170,000.*blocking above 180,000/,
	);
	const over = gauge({ ...policy, estimated: 300000, enabled: false })!;
	assert.equal(over.label, "150%");
	assert.equal(over.width, 100);
	assert.equal(over.background, undefined);
	assert.equal(over.blocking, undefined);
	assert.equal(gauge({ ...policy, estimated: 1, backgroundTokens: 0 })?.background, undefined);
	assert.equal(gauge({ ...policy, estimated: 1, window: 1000 })?.blocking, undefined);
});

test("progress counts to the applied trigger, else native background, and names exceptional states", () => {
	const policy = { enabled: true, window: 1000000, reserveTokens: 16384, backgroundTokens: 583617, estimated: 382000 };
	// Native background checks strictly above blocking - backgroundTokens = 399,999: compaction starts at 400,000.
	const idle = progress(undefined, policy);
	assert.deepEqual([idle.state, idle.at, idle.chip, idle.headline], ["idle", 400000, "382K/400K", "18K to go"]);
	assert.equal(progress(undefined, policy, { trigger: 390000 }).chip, "382K/390K");
	assert.equal(progress(undefined, { ...policy, estimated: 400000 }).headline, "Due");
	assert.equal(progress(undefined, { ...policy, backgroundTokens: 0 }).at, 983617);
	const live = { compactions: [{ taskId: 1, trigger: "threshold", blocking: false, attempt: 1 }] } as LiveState;
	assert.equal(progress(live, policy).state, "active");
	assert.equal(progress({ compactionFailure: { taskId: 2, trigger: "manual" } } as LiveState, policy).chip, "Failed");
	assert.equal(progress(undefined, { ...policy, enabled: false }).chip, "Off");
	assert.deepEqual([progress(undefined, undefined).state, progress(undefined, undefined).chip], ["unknown", "–"]);
	assert.equal(progress(undefined, { ...policy, estimated: 999999 }).share, 1);
});
