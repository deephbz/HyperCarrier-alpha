// A side command and its pane are siblings under Coding's SessionSideProvider. Hand over one speculative
// read per area (even in flight), once. The command owns its lifetime; no history or content in storage.
import type { Preview } from "../chapters/contract.ts";
import type { TimelineResult } from "../metrics/contract.ts";

type Slot<T> = {
	session: string;
	conversation?: string;
	grant: object;
	reply: Promise<T | undefined>;
};

export class Prediction<T> {
	private slots = new Map<string, Slot<T>>();

	start(
		area: string,
		scope: Omit<Slot<T>, "reply">,
		request: (signal: AbortSignal) => Promise<T | undefined>,
	) {
		const controller = new AbortController();
		const { signal } = controller;
		const reply = request(signal).then((value) => signal.aborted ? undefined : value, () => undefined);
		const slot = { ...scope, reply };
		this.slots.set(area, slot);
		const release = () => {
			controller.abort();
			if (this.slots.get(area) === slot) this.slots.delete(area);
		};
		void reply.then((value) => { if (value === undefined) release(); });
		return release;
	}

	take(area: string | undefined, grant: object, session: string, conversation?: string) {
		if (!area) return;
		const slot = this.slots.get(area);
		if (!slot || slot.session !== session || slot.conversation !== conversation || slot.grant !== grant) return;
		this.slots.delete(area);
		return slot.reply;
	}
}

export const usage = new Prediction<TimelineResult>();
export const preview = new Prediction<Preview>();
