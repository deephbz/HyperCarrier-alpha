// Test side of the derive step gate (src/pi/derive-gate.ts). Set `AMPI_FAULT=derive-gate` before the derive Worker starts;
// then the test sees each held derive in order and releases it, so no test waits for a real-time delay.
import { BroadcastChannel } from "node:worker_threads";
import { DERIVE_GATE, type GateNote, type GateOrder } from "../src/pi/derive-gate.ts";

export class DeriveGate {
	#channel = new BroadcastChannel(DERIVE_GATE);
	#notes: GateNote[] = [];
	#read = 0;
	#wake = new Set<() => void>();

	constructor() {
		this.#channel.unref();
		this.#channel.onmessage = (event) => {
			this.#notes.push((event as MessageEvent<GateNote>).data);
			for (const wake of this.#wake) wake();
		};
	}

	/** The index of the first note that matches; rejects after `ms` with the notes seen so far. */
	#first(match: (note: GateNote, at: number) => boolean, ms: number, what: string): Promise<number> {
		return new Promise((resolve, reject) => {
			const check = () => {
				const at = this.#notes.findIndex(match);
				if (at < 0) return;
				clearTimeout(timer); this.#wake.delete(check); resolve(at);
			};
			const timer = setTimeout(() => {
				this.#wake.delete(check);
				reject(new Error(`derive gate: no ${what} within ${ms} ms; notes ${JSON.stringify(this.#notes)}`));
			}, ms);
			this.#wake.add(check);
			check();
		});
	}

	/** The path of the next derive that the Worker holds, in hold order. */
	async held(ms = 10_000): Promise<string> {
		const at = await this.#first((note, i) => i >= this.#read && "held" in note, ms, "held derive");
		this.#read = at + 1;
		return (this.#notes[at] as { held: string }).held;
	}

	/** Resolves once the Worker has applied an urgent mark for `path`; a release sent after this sees the mark. */
	async urgent(path: string, ms = 10_000): Promise<void> {
		await this.#first((note) => "urgent" in note && note.urgent === path, ms, `urgent mark for ${path}`);
	}

	release(path: string): void { this.#order({ release: path }); }
	/** Frees every held and later derive. */
	open(): void { this.#order({ open: true }); }
	close(): void { this.#channel.close(); }
	#order(order: GateOrder): void { this.#channel.postMessage(order); }
}
