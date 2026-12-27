// Seeded choices: the same seed gives the same run. `SWARM_SEED` replays one, `SWARM_RUNS` sets how many to try.
export class Choice {
	#state: number;
	constructor(seed: number) { this.#state = Math.imul(seed + 1, 0x9e3779b1) >>> 0; }
	/** An integer from 0 up to `below`. */
	to(below: number): number {
		this.#state = (this.#state + 0x6d2b79f5) >>> 0;
		let mixed = this.#state;
		mixed = Math.imul(mixed ^ (mixed >>> 15), mixed | 1);
		mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
		return ((mixed ^ (mixed >>> 14)) >>> 0) % below;
	}
	of<T>(items: readonly T[]): T { return items[this.to(items.length)]!; }
	/** True once in `times`. */
	once(times: number): boolean { return this.to(times) === 0; }
}

export async function seeded(runs: number, run: (choice: Choice, seed: number) => void | Promise<void>): Promise<void> {
	const { SWARM_SEED, SWARM_RUNS } = process.env;
	const seeds = SWARM_SEED === undefined ? Array.from({ length: Number(SWARM_RUNS ?? runs) }, (_, n) => n) : [Number(SWARM_SEED)];
	for (const seed of seeds)
		try { await run(new Choice(seed), seed); } catch (error) { throw new Error(`replay with SWARM_SEED=${seed}`, { cause: error }); }
}
