// What changed since this device last said it had read the garden: the parts, by the commits after that one that were
// not the person's own. The first look at a garden marks nothing.
import { useCallback, useEffect, useMemo, useState } from "react";
import type { GardenState } from "../contract.ts";

const keyOf = (garden: string) => `hc.garden.seen:${garden}`;

export function useSeen(garden: string, state: GardenState): { fresh: ReadonlySet<string>; seen: () => void } {
	const [read, setRead] = useState<number>(() => Number(localStorage.getItem(keyOf(garden)) ?? state.n));
	const seen = useCallback(() => {
		localStorage.setItem(keyOf(garden), String(state.n));
		setRead(state.n);
	}, [garden, state.n]);
	useEffect(() => {
		if (localStorage.getItem(keyOf(garden)) === null) localStorage.setItem(keyOf(garden), String(read));
	}, [garden, read]);
	const fresh = useMemo(
		() => new Set(state.log.filter((one) => one.n > read && one.by === "gardener").flatMap((one) => one.changed.filter((change) => change.touch !== "removed").map(({ id }) => id))),
		[state.log, read],
	);
	return { fresh, seen };
}
