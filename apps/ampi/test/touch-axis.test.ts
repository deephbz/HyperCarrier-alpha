import "./bound.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { stubForTest, stubGlobals } from "./globals.ts";

// touch-axis.ts: one axis decision per touch drag for the drawer swipe and the reader's scroll inputs. A fake window
// carries touch-shaped events. The import has no effect: tests that stub `window` as a bare object import it too.
// `window` is a stub only while this file's code runs (test/globals.ts): files can share one process.
const restoreImport = stubGlobals({ window: globalThis });
const { installTouchAxis, lockAxis, onAxisLock, onDetachedTouch, touchAxis } = await import("../web/src/touch-axis.ts");
restoreImport();
const target = new EventTarget();
const restoreInstall = stubGlobals({ window: target });
const uninstall = installTouchAxis();
restoreInstall();

function fire(type: string, ...points: [number, number][]) {
	fireAt(target, undefined, type, ...points);
}

/** Dispatches on `at`; `start` stands for the touch's start target, the node a browser keeps for the whole drag. */
function fireAt(at: EventTarget, start: EventTarget | undefined, type: string, ...points: [number, number][]) {
	const event = new Event(type);
	const touches = type === "touchend" || type === "touchcancel" ? [] : points.map(([clientX, clientY], identifier) => ({ identifier, clientX, clientY }));
	Object.defineProperty(event, "touches", { value: touches });
	if (start) Object.defineProperty(event, "target", { value: start });
	at.dispatchEvent(event);
}

test("the lock waits for 10 px, then takes x only for a mostly sideways drag", (t) => {
	stubForTest(t, { window: target });
	assert.equal(lockAxis(6, 6), "pending");
	assert.equal(lockAxis(16, 10), "x");
	assert.equal(lockAxis(15, 10), "y", "|dx| = 1.5·|dy| is no sideways drag");
	assert.equal(lockAxis(-12, 0), "x");
	assert.equal(lockAxis(0, -12), "y");
});

test("a drag holds its axis until the finger lifts, and the lock reports once", (t) => {
	stubForTest(t, { window: target });
	const locks: string[] = [];
	const unbind = onAxisLock((_event, axis) => locks.push(axis));
	assert.equal(touchAxis(), "y", "no drag reads as today's reader input");
	fire("touchstart", [100, 100]);
	assert.equal(touchAxis(), "pending");
	fire("touchmove", [104, 101]);
	assert.equal(touchAxis(), "pending", "the first pixels of a drag are no reader input yet");
	fire("touchmove", [130, 102]);
	fire("touchmove", [131, 160]);
	assert.equal(touchAxis(), "x", "a later vertical move keeps the sideways lock");
	fire("touchend");
	assert.equal(touchAxis(), "y");
	fire("touchstart", [100, 100]);
	fire("touchmove", [102, 140]);
	fire("touchmove", [180, 141]);
	assert.equal(touchAxis(), "y", "a later sideways move keeps the vertical lock");
	fire("touchcancel");
	assert.deepEqual(locks, ["x", "y"]);
	unbind();
});

test("a second install only counts; the last uninstall stops the axis", (t) => {
	stubForTest(t, { window: target });
	const second = installTouchAxis();
	second();
	second();
	fire("touchstart", [100, 100]);
	assert.equal(touchAxis(), "pending", "the first install still holds");
	fire("touchend");
	uninstall();
	fire("touchstart", [100, 100]);
	assert.equal(touchAxis(), "y", "no install: no drag");
	installTouchAxis();
});

test("a second finger makes the drag a pinch: reader input, no sideways drag", (t) => {
	stubForTest(t, { window: target });
	fire("touchstart", [100, 100]);
	fire("touchstart", [100, 100], [200, 200]);
	assert.equal(touchAxis(), "y");
	fire("touchend");
});

test("a drag whose start target leaves the document keeps its axis and reaches the detached listeners", (t) => {
	stubForTest(t, { window: target });
	// A connected start target's events reach window; a detached one's reach only the node (a render replaced it).
	const node = Object.assign(new EventTarget(), { isConnected: true });
	const seen: string[] = [];
	const locks: string[] = [];
	const off = [onDetachedTouch("touchmove", () => seen.push("move")), onDetachedTouch("touchend", () => seen.push("end"))];
	const unbind = onAxisLock((_event, axis) => locks.push(axis));
	fireAt(target, node, "touchstart", [100, 100]);
	fireAt(node, node, "touchmove", [104, 100]);
	assert.deepEqual(seen, [], "a connected target's events reach window, so nothing is forwarded");
	node.isConnected = false;
	fireAt(node, node, "touchmove", [130, 101]);
	assert.equal(touchAxis(), "x", "the detached drag still locks its axis");
	assert.deepEqual(locks, ["x"]);
	fireAt(node, node, "touchend");
	assert.deepEqual(seen, ["move", "end"]);
	assert.equal(touchAxis(), "y", "the detached touchend ends the drag");
	fireAt(node, node, "touchmove", [200, 100]);
	assert.deepEqual(seen, ["move", "end"], "after the drag ends, the old target is no longer followed");
	for (const stop of off) stop();
	unbind();
});
