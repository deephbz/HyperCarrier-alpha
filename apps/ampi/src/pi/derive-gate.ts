// Test fault `AMPI_FAULT=derive-gate`: a step gate on the derive Worker's backlog. Scope: tests only; unset, nothing runs.
// A test sets the pace of re-derives by releasing them one at a time, instead of slowing each one with a real-time delay
// (`derive-delay:<ms>`). The Worker and the test talk over one BroadcastChannel, so no hub type carries the fault.
// Worker to test: `{ held: path }` when a derive waits, `{ urgent: path }` once an urgent mark is applied to the queue.
// Test to Worker: `{ release: path }` frees that held derive; `{ open: true }` frees it and every later one.
// One cache per test: a path names the derive. The test side is apps/ampi/test/derive-gate.ts.
import { BroadcastChannel } from "node:worker_threads";

export const DERIVE_GATE = "ampi-derive-gate";
export type GateNote = { held: string } | { urgent: string };
export type GateOrder = { release: string } | { open: true };

/** The Worker side; undefined unless the fault is set. */
export function deriveGate(fault = process.env.AMPI_FAULT) {
	if (fault !== "derive-gate") return undefined;
	const channel = new BroadcastChannel(DERIVE_GATE), waiting = new Map<string, () => void>();
	let open = false;
	channel.unref();
	channel.onmessage = (event) => {
		const order = (event as MessageEvent<GateOrder>).data;
		if ("open" in order) { open = true; for (const release of waiting.values()) release(); waiting.clear(); return; }
		waiting.get(order.release)?.(); waiting.delete(order.release);
	};
	const note = (value: GateNote) => channel.postMessage(value);
	return {
		/** Resolves when the test releases this derive. */
		hold(path: string): Promise<void> {
			note({ held: path });
			return open ? Promise.resolve() : new Promise((resolve) => { waiting.set(path, resolve); });
		},
		/** Tells the test that an urgent mark reached the queue, so a release sent after this sees it. */
		urgent(path: string): void { note({ urgent: path }); },
	};
}
