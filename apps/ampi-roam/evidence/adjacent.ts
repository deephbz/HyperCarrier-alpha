// One earlier and one later page per view. A press during a read joins it; an evicted page cannot
// re-enter the cache after a late reply. Only projected evidence rows survive the wire response.
type Direction = "older" | "newer";
type Slot<T> = { anchor: number; value?: T; pending?: Promise<T | undefined>; stop?: AbortController };

export class Adjacent<T> {
	private slots = new Map<Direction, Slot<T>>();

	at(direction: Direction, anchor: number) {
		const slot = this.slots.get(direction);
		return slot?.anchor === anchor ? slot : undefined;
	}

	drop(direction: Direction) {
		this.slots.get(direction)?.stop?.abort();
		this.slots.delete(direction);
	}

	clear() {
		this.drop("older");
		this.drop("newer");
	}

	seed(direction: Direction, anchor: number, value: T) {
		this.drop(direction);
		this.slots.set(direction, { anchor, value });
	}

	read(direction: Direction, anchor: number, load: (signal: AbortSignal) => Promise<T | undefined>) {
		const hit = this.at(direction, anchor);
		if (hit) return hit.pending ?? Promise.resolve(hit.value);
		this.drop(direction);
		const stop = new AbortController();
		const slot: Slot<T> = { anchor, stop };
		this.slots.set(direction, slot);
		const pending = load(stop.signal).catch(() => undefined).then((value) => {
			if (this.slots.get(direction) !== slot) return;
			if (value === undefined) this.slots.delete(direction);
			else this.slots.set(direction, { anchor, value });
			return value;
		});
		slot.pending = pending;
		return pending;
	}
}
