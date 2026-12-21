// Durable starts on a strict crossing before generation. W is a working target, not an output reservation.
import type { Stored } from "./contract.ts";
import { nativeFloor } from "./floor.ts";
import type { Budget } from "./types.ts";
export function compile(
	target: NonNullable<Stored["target"]>,
	choice: { working: number; percent: number; keepset: boolean },
	revision: number,
): Budget {
	const { capacity, reserve, provider, model, keepRecent, enabled } = target;
	const { working, percent, keepset } = choice;
	if (
		!enabled ||
		![working, percent, reserve, capacity, keepRecent, revision].every(
			Number.isSafeInteger,
		) ||
		working <= 0 ||
		working > capacity ||
		percent < 1 ||
		percent > 100 ||
		reserve < 0 ||
		keepRecent < 0 ||
		!Number.isSafeInteger(working * percent)
	)
		throw new Error("Invalid working budget.");
	const trigger = Math.ceil((working * percent) / 100);
	const blocking = capacity - reserve;
	// A planner miss leaves the chosen native trigger intact, even as system and tool sizes change.
	const floor = nativeFloor(keepRecent);
	if (trigger > blocking || trigger < floor)
		throw new Error(
			`Choose a threshold of at least ${floor} tokens (the smallest workable for this model) and below the model safety limit.`,
		);
	return {
		provider,
		model,
		capacity,
		reserve,
		working,
		percent,
		keepset,
		revision,
		trigger,
		backgroundTokens: blocking - trigger + 1,
	};
}
