import "./bound.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import fc from "fast-check";
import { createBuilder, fingerprint, type BuilderOptions, type BuilderState, type ModelInput, type ModelResult, type SourceSnapshot, type Store } from "../src/arc/core/index.ts";
import { automaticSchedule, type ScheduleState } from "../src/arc/service/schedule.ts";
import { checkProperty } from "./property.ts";

// Model test of the Arc automatic schedule composed with the real Builder, as the service composes them
// (src/arc/service/runtime.ts tick: observe every Session's snapshot, tick(auto, true), run the Builder), on virtual
// time and in-process. Contract: arc.md / Triggers, Validation and retry. Generated runs mix triggers, other Rarebits,
// time, restarts, the auto setting, manual Builds, held and failing model calls, over two Sessions.
// Invariants, each checked on every step of every run:
//   floor     an automatic request needs four Rarebits;
//   debounce  a trigger-driven automatic request comes at least 20 s after the Session's latest trigger;
//   backoff   a retry of a failed Build comes no earlier than the retry time the failure set;
//   one Build an automatic request never joins a Session that is building, queued or waiting, and a Session runs at
//             most one model call at a time;
//   off       with auto off, no automatic request is made and nothing stays scheduled;
//   no double an automatic Build never rebuilds the source its Session's last receipt already covers;
//   restart   the requests and model calls are the same when the service restarts from its saved state;
//   no loss   a trigger observed with auto on, and kept on, ends covered by a receipt once time passes.
// The exact due times of the single-Session rules are the reference property in arc-core.test.ts.
// The service wiring (child process, poll steps, hub replica) stays proven by arc-v2-triggers.test.ts.

const MODEL = "fixture/model", SESSIONS = ["h/a", "h/b"] as const;
type Session = (typeof SESSIONS)[number];
type Step =
	| { k: "trigger" | "other" | "manual" | "release"; s: Session }
	| { k: "plan"; s: Session; hold: boolean; fail: boolean }
	| { k: "advance"; ms: number }
	| { k: "auto"; on: boolean }
	| { k: "restart" };

function answer(input: ModelInput): ModelResult {
	const data = JSON.parse(input.prompt.split("\nAnswer rejected:")[0]!);
	// A Build of an unchanged source reads no new Rarebits: the answer adds nothing.
	if (!data.rarebits.length) return { kind: "answer", answer: { model: MODEL, text: JSON.stringify({ chapters: [], points: [] }), usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, cost: .01 } } };
	const item = data.rarebits.at(-1), claim = { text: "Review the work.", cites: [{ id: item.id, quote: item.text }] };
	return { kind: "answer", answer: { model: MODEL, text: JSON.stringify({ goal: claim, now: claim, chapters: [{ firstId: data.rarebits[0].id, label: "Reviewing the work", closed: true, summary: { scope: claim, bullets: [] } }], points: [] }), usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, cost: .01 } } };
}
class MemoryStore implements Store {
	data?: BuilderState;
	load() { return this.data ? structuredClone(this.data) : undefined; }
	save(value: BuilderState) { this.data = structuredClone(value); }
}
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
const iso = (ms: number) => new Date(ms).toISOString();

type Trace = string[];
/** Runs the steps and checks every invariant on the way; returns the trace of requests and model calls. */
async function simulate(steps: Step[], restarts: boolean): Promise<Trace> {
	let time = Date.UTC(2026, 0, 1), auto = true, ids = 0;
	const trace: Trace = [], items = new Map<Session, SourceSnapshot["items"]>(SESSIONS.map((s) => [s, []]));
	const lastTrigger = new Map<Session, number>(), autoSince = new Map<Session, number>();
	const plans = new Map<Session, { hold: boolean; fail: boolean }[]>(SESSIONS.map((s) => [s, []]));
	const held = new Map<Session, () => void>(), inFlight = new Map<Session, number>();
	const current = (s: Session): SourceSnapshot => {
		const list = items.get(s)!;
		return { session: s, items: structuredClone(list), entries: list.map((i) => ({ id: i.id, at: i.t!, tokens: 10, cost: .1 })), selector: "fixture", sourceVersion: `v${list.length}`, prefixWitness: `p${list.length}`, fingerprint: fingerprint(list) };
	};
	const sessionOf = (input: ModelInput) => SESSIONS.find((s) => input.prompt.includes(`"${s}#`));
	// The Builder turns a throw from the model port into an uncertain call, so a fixture fault or a broken invariant
	// inside a call is recorded here and fails the step instead of pausing the Session.
	const faults: string[] = [];
	const store = new MemoryStore();
	const options: BuilderOptions = {
		store, settings: () => ({ model: MODEL, retries: 0 }), id: () => `id-${++ids}`, now: () => iso(time), monotonic: () => time,
		source: {
			snapshot: async (ref) => current(ref as Session),
			check: async (snap) => fingerprint(items.get(snap.session as Session)!.slice(0, snap.items.length)) === snap.fingerprint ? { kind: "same-prefix" } : { kind: "history-changed", sourceVersion: "x", reason: "fixture" },
		},
		model: {
			reconcile: async () => "gone",
			call: async (input, _model, _permit, context) => {
				const s = sessionOf(input);
				if (!s) { faults.push(`fixture: no Session in the prompt ${input.prompt.slice(0, 200)}`); throw new Error("fixture fault"); }
				context.started({ pid: 4242, startedAt: "synthetic" });
				inFlight.set(s, (inFlight.get(s) ?? 0) + 1);
				if (inFlight.get(s) !== 1) faults.push(`one Build: ${s} runs ${inFlight.get(s)} model calls at once`);
				const plan = plans.get(s)!.shift();
				trace.push(`call ${s} @${time} ${items.get(s)!.length}`);
				if (plan?.fail) trace.push(`fail ${s}`);
				if (plan?.hold) await new Promise<void>((resolve) => held.set(s, resolve));
				inFlight.set(s, inFlight.get(s)! - 1);
				context.exited();
				if (plan?.fail) return { kind: "failed", code: "model", message: "Synthetic provider unavailable" };
				try { return answer(input); } catch (error) { faults.push(`fixture: no answer for ${input.prompt.slice(0, 300)}: ${error}`); throw error; }
			},
		},
		admission: { acquire: async () => ({ kind: "permit", permit: { id: `permit-${ids}` } }), release: async () => {} },
	};
	let builder = createBuilder(options), saved: ScheduleState = {};
	// The schedule's view of the Builder: every automatic request is checked against the invariants before it reaches the Builder.
	const checked = () => ({
		...builder,
		status: () => builder.status(), receipts: () => builder.receipts(),
		request: async (...args: Parameters<typeof builder.request>) => {
			const [sessionRef, requestId, , requester] = args, s = sessionRef as Session;
			assert.equal(requester, "source");
			assert.ok(auto, `off: an automatic request for ${s} with auto off`);
			assert.ok(items.get(s)!.length >= 4, `floor: an automatic request for ${s} with ${items.get(s)!.length} Rarebits`);
			const retryAt = /^retry:[^:]+:(\d{4}-\d\d-\d\dT[\d:.]+Z):/.exec(requestId)?.[1];
			if (requestId.startsWith("retry:")) assert.ok(retryAt && time >= Date.parse(retryAt), `backoff: a retry for ${s} at ${iso(time)}, before its failure's retry time ${retryAt}`);
			else assert.ok(time >= lastTrigger.get(s)! + 20_000, `debounce: an automatic request for ${s} at ${time}, ${time - lastTrigger.get(s)!} ms after its latest trigger`);
			const state = builder.status().find((st) => st.sessionRef === s)?.state;
			assert.ok(!["building", "queued", "waiting"].includes(state ?? ""), `one Build: an automatic request for ${s} while it is ${state}`);
			const result = await builder.request(...args);
			trace.push(`auto ${s} @${time} ${requestId.split(":")[0]} ${result.outcome}${"code" in result ? ` ${result.code}` : ""}`);
			return result;
		},
	});
	const startSchedule = () => automaticSchedule({ builder: checked() as never, source: { snapshot: async (s) => current(s as Session) }, state: structuredClone(saved), save: (state) => { saved = JSON.parse(JSON.stringify(state)); }, now: () => time });
	let schedule = startSchedule();
	let receipts = new Map<string, string>();

	async function step() {
		for (const s of SESSIONS) schedule.observe(current(s), auto);
		await schedule.tick(auto, true);
		if (!auto) assert.deepEqual(schedule.pending(), [], "off: nothing stays scheduled with auto off");
		void builder.run();
		await settle(); await settle();
		assert.deepEqual(faults, [], "no fixture fault and no call-time invariant broken");
		// No double: a new receipt from an automatic Build never repeats the source of the Session's previous receipt.
		for (const r of builder.receipts()) {
			const before = receipts.get(r.sessionRef), build = r.receipt.builds.at(-1)!;
			if (before === `${r.revision}`) continue;
			const previous = receipts.get(`${r.sessionRef}#fp`);
			if (build.requester === "source" && previous !== undefined) assert.notEqual(r.receipt.fingerprint, previous, `no double: an automatic Build of ${r.sessionRef} rebuilt the source its last receipt covered`);
			receipts.set(r.sessionRef, `${r.revision}`); receipts.set(`${r.sessionRef}#fp`, r.receipt.fingerprint);
		}
	}
	for (const event of steps) {
		if (event.k === "advance") time += event.ms;
		if (event.k === "trigger" || event.k === "other") {
			const list = items.get(event.s)!;
			list.push({ id: `${event.s}#${list.length}`, kind: event.k === "trigger" ? "user" : "compaction", owner: event.k === "trigger", text: `Synthetic evidence ${list.length}.`, t: iso(time) });
			if (event.k === "trigger") { lastTrigger.set(event.s, time); if (auto) autoSince.set(event.s, list.length); else autoSince.delete(event.s); }
		}
		if (event.k === "auto") { auto = event.on; if (!auto) autoSince.clear(); }
		if (event.k === "plan") plans.get(event.s)!.push({ hold: event.hold, fail: event.fail });
		if (event.k === "release") { held.get(event.s)?.(); held.delete(event.s); }
		if (event.k === "manual" && items.get(event.s)!.length) trace.push(`manual ${event.s} @${time} ${(await builder.request(event.s, `manual-${trace.length}`, "manual", "owner")).outcome}`);
		// A restart replaces the schedule and the Builder with new ones from their saved state; only between calls.
		if (event.k === "restart" && restarts && !held.size) { trace.push("restart"); await settle(); builder = createBuilder(options); schedule = startSchedule(); }
		await step();
	}
	// No loss: release every held call, let model calls answer, and let time pass past every debounce, cadence and backoff.
	for (const s of SESSIONS) plans.set(s, []);
	for (const release of held.values()) release();
	held.clear();
	for (let i = 0; i < 12; i++) { time += 600_000; await step(); }
	for (const s of SESSIONS) {
		const last = autoSince.get(s);
		if (last === undefined || last < 4) continue;
		const receipt = builder.receipts().find((r) => r.sessionRef === s)?.receipt;
		trace.push(`covered ${s}`);
		assert.ok(receipt && receipt.asOfCount >= last, `no loss: ${s}'s trigger at Rarebit ${last} with auto on is not covered (receipt as of ${receipt?.asOfCount ?? "none"}). Trace: ${trace.join("; ")}. Schedule: ${JSON.stringify(saved)}. Status: ${JSON.stringify(builder.status().map(({ record, ...st }) => st))}`);
	}
	return trace;
}

const session = fc.constantFrom(...SESSIONS);
const stepArb: fc.Arbitrary<Step> = fc.oneof(
	{ arbitrary: session.map((s) => ({ k: "trigger", s }) as Step), weight: 6 },
	{ arbitrary: session.map((s) => ({ k: "other", s }) as Step), weight: 1 },
	{ arbitrary: fc.oneof(fc.constantFrom(1_000, 2_000, 19_999, 20_000, 20_001, 280_000, 299_999, 300_000), fc.integer({ min: 0, max: 400_000 })).map((ms) => ({ k: "advance", ms }) as Step), weight: 6 },
	{ arbitrary: fc.constant({ k: "restart" } as Step), weight: 1 },
	{ arbitrary: fc.boolean().map((on) => ({ k: "auto", on }) as Step), weight: 1 },
	{ arbitrary: session.map((s) => ({ k: "manual", s }) as Step), weight: 1 },
	{ arbitrary: fc.record({ s: session, hold: fc.boolean(), fail: fc.boolean() }).map((p) => ({ k: "plan", ...p }) as Step), weight: 3 },
	{ arbitrary: session.map((s) => ({ k: "release", s }) as Step), weight: 2 },
);

test("Arc schedule model: floor, debounce, backoff, one Build, off, no double, restart and no loss hold over generated runs of two Sessions", async () => {
	const seen = new Map<string, number>();
	await checkProperty(fc.asyncProperty(fc.array(stepArb, { maxLength: 60, size: "max" }), async (steps) => {
		const withRestarts = await simulate(steps, true);
		for (const line of withRestarts) { const kind = line.split(" ").filter((w) => !w.startsWith("h/") && !w.startsWith("@") && !/^\d+$/.test(w)).join(" "); seen.set(kind, (seen.get(kind) ?? 0) + 1); }
		assert.deepEqual(withRestarts.filter((line) => line !== "restart"), await simulate(steps, false), "restart: the saved state carries the whole schedule");
	}), { numRuns: 150 });
	// The generated runs reach every behavior the invariants speak about; a weak generator fails here, not silently.
	if (process.env.AMPI_ARC_MODEL_STATS) console.log(Object.fromEntries([...seen].sort()));
	for (const kind of ["auto auto accepted", "auto retry accepted", "call", "fail", "manual accepted", "restart", "covered"]) assert.ok((seen.get(kind) ?? 0) >= 20, `the runs reached "${kind}" only ${seen.get(kind) ?? 0} times`);
});
