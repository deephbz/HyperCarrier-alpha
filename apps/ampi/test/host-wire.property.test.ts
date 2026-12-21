import "./bound.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import fc from "fast-check";
import { ackResult, commandFrame, commandResult, controlSubmissions, relaunchCheck, relaunchResult, submitArgs, threadOf, type AgentAck } from "../src/pi/host-wire.ts";
import type { CommandAck, ControlSubmission, RelaunchCheck, ThreadRelaunched } from "../src/shared/protocol.ts";
import { checkProperty } from "./property.ts";

// The Host's op wire readers (src/pi/host-wire.ts) as properties over generated frames. A reader sits between the
// remote agent's JSON and the hub's replicated values, so it must hold three things for every frame:
//   totality: any JSON frame reads without an exception other than the reader's own typed refusal;
//   preservation: a valid record reads as itself, every field included, after a JSON round trip;
//   canonical form: reading a reader's own output again changes nothing.
// The example proofs of these readers run through a live hub and the real remote agent (control-submission-wire,
// pi-relaunch, pi-host-c slash cases). This file checks the readers alone, in-process.

const json = fc.jsonValue({ maxDepth: 2 });
/** A field that is the valid value most of the time and any JSON value otherwise: the near misses a coercion meets. */
const nearly = <T>(valid: fc.Arbitrary<T>) => fc.oneof({ arbitrary: valid, weight: 3 }, { arbitrary: json, weight: 1 });
const roundTrip = <T>(value: T): T => JSON.parse(JSON.stringify(value));
const optional = <T extends Record<string, unknown>>(model: { [K in keyof T]: fc.Arbitrary<T[K]> }) => fc.record(model, { requiredKeys: [] }).map(roundTrip) as fc.Arbitrary<Partial<T>>;
const text = fc.string({ maxLength: 12 });
/** No key holds `undefined` at any depth: chord's diff cannot carry it (host-wire.ts `defined`). */
function noUndefined(value: unknown, path = "$"): void {
	if (Array.isArray(value)) return value.forEach((v, i) => noUndefined(v, `${path}[${i}]`));
	if (value && typeof value === "object") for (const [k, v] of Object.entries(value)) {
		assert.notEqual(v, undefined, `${path}.${k} is undefined`);
		noUndefined(v, `${path}.${k}`);
	}
}

const validSubmission: fc.Arbitrary<ControlSubmission> = fc.record({
	submission: text, deliverAs: fc.constantFrom("steer", "followUp"), state: fc.constantFrom("queued", "delivered", "returned", "dropped"),
	at: fc.integer({ min: 0, max: 4_102_444_800_000 }), entryId: text, text, truncated: fc.constant(true), images: fc.integer({ min: 1, max: 9 }),
}, { requiredKeys: ["submission", "deliverAs", "state", "at"] }).map(roundTrip) as fc.Arbitrary<ControlSubmission>;
const strings = fc.array(text, { maxLength: 3 });
const validCheck: fc.Arbitrary<RelaunchCheck> = fc.record({
	activity: fc.constantFrom("idle", "working", "compacting", "blocked"), queued: fc.nat(20), editorEmpty: fc.boolean(), dropped: strings, control: fc.boolean(),
}).map(roundTrip);
const validRelaunched = fc.record({
	evidence: fc.constantFrom("started", "unknown"), pane: text, stopped: fc.record({ pid: fc.integer({ min: 1, max: 99_999 }), signal: fc.constantFrom("SIGTERM", "SIGKILL", "SIGINT") }),
	returned: strings, delivered: strings, dropped: fc.array(text, { minLength: 1, maxLength: 3 }), warning: text, repeat: fc.constant(true), startedBy: fc.constantFrom("carrier", "shell"),
}, { requiredKeys: ["evidence", "pane", "stopped", "returned", "delivered"] }).map(roundTrip) as fc.Arbitrary<Exclude<ThreadRelaunched, { evidence: "checked" }>>;
const validCommand = fc.record({
	via: text, disposition: fc.constantFrom("handled", "started", "queued", "dispatched"), notice: text,
	effect: optional<NonNullable<CommandAck["effect"]>>({ model: text, thinking: text, requested: text, changed: fc.boolean(), name: text }),
	evidence: text, entryId: text, submission: text,
}, { requiredKeys: ["disposition"] }).map(roundTrip) as fc.Arbitrary<CommandAck>;

/** An ack whose known fields are near misses of valid values, plus unknown keys. */
const ack: fc.Arbitrary<AgentAck> = fc.tuple(optional<Record<string, unknown>>({
	via: nearly(text), evidence: nearly(fc.constantFrom("started", "unknown", "checked", "sent")), entryId: nearly(text), submission: nearly(text),
	submissions: nearly(fc.array(fc.oneof(validSubmission, optional<Record<string, unknown>>({ submission: nearly(text), deliverAs: json, state: json, at: json, entryId: json, text: json, truncated: json, images: json }), json), { maxLength: 3 })),
	pane: nearly(text), warning: nearly(text), repeat: nearly(fc.boolean()), startedBy: nearly(fc.constantFrom("carrier", "herdr", "shell", "tmux")),
	stopped: nearly(optional<Record<string, unknown>>({ pid: nearly(fc.nat()), signal: nearly(text) })), returned: nearly(strings), delivered: nearly(strings), dropped: nearly(strings),
	check: nearly(optional<Record<string, unknown>>({ activity: nearly(fc.constantFrom("idle", "working", "compacting", "blocked", "asleep")), queued: nearly(fc.nat(20)), editorEmpty: json, dropped: nearly(strings), control: json })),
	disposition: nearly(fc.constantFrom("handled", "started", "queued", "dispatched")), notice: nearly(text), effect: json,
}), fc.dictionary(fc.string({ maxLength: 4 }), json, { maxKeys: 2 })).map(([known, extra]) => ({ ...extra, ...known, t: "ack", id: 1, ok: true }) as AgentAck);

/** Any thrown value of a reader must be its typed refusal; anything else is a crash on a frame. */
function read<T>(reader: () => T, refusal?: string): { value?: T; refused?: string } {
	try { return { value: reader() }; }
	catch (error) {
		const code = (error as { code?: string }).code;
		assert.ok(refusal && code === refusal, `the reader threw ${String(error)} (code ${code}) on a JSON frame`);
		return { refused: code };
	}
}

test("host-wire property: every reader is total on any JSON frame, drops undefined keys, and is canonical on its own output", async () => {
	await checkProperty(fc.property(ack, (frame) => {
		const wire = roundTrip(frame);
		const action = read(() => ackResult(wire)).value!;
		noUndefined(action);
		assert.deepEqual(ackResult({ ...action, t: "ack", id: 1, ok: true } as AgentAck), action, "ackResult is canonical");
		for (const s of action.submissions ?? []) assert.deepEqual(controlSubmissions([s]), [s], "a read submission reads as itself");

		const checked = read(() => relaunchCheck(wire)).value!;
		noUndefined(checked);
		assert.ok(checked.evidence === "checked", "relaunchCheck always answers with a check");
		assert.ok(["idle", "working", "compacting", "blocked"].includes(checked.check.activity));
		assert.deepEqual(relaunchCheck({ ...wire, check: checked.check }), checked, "relaunchCheck is canonical");

		const relaunched = read(() => relaunchResult(wire)).value!;
		noUndefined(relaunched);
		assert.ok(relaunched.evidence === "started" || relaunched.evidence === "unknown");
		assert.deepEqual(relaunchResult({ t: "ack", id: 1, ok: true, ...relaunched } as AgentAck), relaunched, "relaunchResult is canonical");

		const command = read(() => commandResult(wire), "control_unconfirmed");
		assert.equal(command.refused !== undefined, !wire.disposition, "commandResult refuses exactly an ack without a disposition");
		if (command.value) {
			noUndefined(command.value);
			assert.deepEqual(commandResult({ t: "ack", id: 1, ok: true, ...command.value } as AgentAck), command.value, "commandResult is canonical");
		}
	}), { numRuns: 2000 });
});

test("host-wire property: a valid record reads as itself, every field included, after a JSON round trip", async () => {
	await checkProperty(fc.property(fc.array(validSubmission, { maxLength: 4 }), validCheck, validRelaunched, validCommand, (submissions, check, relaunched, command) => {
		assert.deepEqual(controlSubmissions(roundTrip(submissions)), submissions, "controlSubmissions keeps every field");
		assert.deepEqual(ackResult(roundTrip({ t: "ack", id: 1, ok: true, submissions } as AgentAck)).submissions, submissions, "ackResult relays the submissions whole");
		assert.deepEqual(relaunchCheck(roundTrip({ t: "ack", id: 1, ok: true, check } as AgentAck)), { evidence: "checked", check });
		assert.deepEqual(relaunchResult(roundTrip({ t: "ack", id: 1, ok: true, ...relaunched } as AgentAck)), relaunched, "relaunchResult keeps every field");
		assert.deepEqual(commandResult(roundTrip({ t: "ack", id: 1, ok: true, ...command } as AgentAck)), command, "commandResult keeps every field");
	}), { numRuns: 1000 });
});

test("host-wire property: a submit refuses exactly an empty message and unmarked slash text; a command frame carries only its defined keys", async () => {
	const args = optional<Record<string, unknown>>({
		content: nearly(fc.oneof(text, fc.constantFrom("", "  ", "/model x", " /stop", "hello"))), asText: nearly(fc.boolean()), whenBusy: nearly(fc.constantFrom("steer", "followUp")),
		images: nearly(fc.array(optional<Record<string, unknown>>({ data: nearly(text), mimeType: nearly(fc.constantFrom("image/png", "image/jpeg")) }), { maxLength: 2 })),
		name: nearly(text), args: nearly(text), key: nearly(text), abort: nearly(fc.boolean()), threadId: nearly(text),
	});
	await checkProperty(fc.property(args, (raw) => {
		const wire = roundTrip(raw) as any;
		const images = Array.isArray(wire.images) ? wire.images.length : 0, textOf = String(wire.content ?? "");
		const empty = !textOf.trim() && !images, slash = !images && textOf.trim().startsWith("/") && wire.asText !== true;
		const submit = read(() => submitArgs(wire), "invalid");
		assert.equal(submit.refused !== undefined, empty || slash, "submitArgs refuses exactly an empty message or unmarked slash text");
		if (submit.value) {
			assert.equal(submit.value.text, textOf);
			assert.equal(submit.value.deliverAs, wire.whenBusy === "steer" ? "steer" : "followUp");
			assert.equal(submit.value.images.length, images);
			for (const image of submit.value.images) assert.ok(typeof image.data === "string" && typeof image.mimeType === "string");
		}
		const frame = read(() => commandFrame(wire)).value!;
		noUndefined(frame.cmd);
		assert.equal(frame.cmd.t, "command");
		assert.equal(frame.name, String(wire.name ?? ""));
		assert.deepEqual(Object.keys(frame.cmd).sort(), ["t", "name", ...["args", "key"].filter((k) => typeof wire[k] === "string"), ...(wire.abort === true ? ["abort"] : []), ...(wire.whenBusy === "steer" ? ["deliverAs"] : [])].sort());
		assert.equal(threadOf(wire), typeof wire?.threadId === "string" ? wire.threadId : undefined);
	}), { numRuns: 2000 });
	for (const value of [null, 0, "x", [], [{ threadId: "t" }]]) assert.equal(threadOf(value), undefined, `threadOf(${JSON.stringify(value)})`);
});
