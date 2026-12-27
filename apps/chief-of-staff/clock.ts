// The clock's arithmetic, free of the runtime. A wake-up owes at most one delivery: the latest of its times that has
// passed since the last one delivered, however many passed while the machine slept or the session worked.
import { DAYS, type Wake } from "./config.ts";

/** What is kept of a wake-up: its schedule as text, when that schedule was first seen, the last time delivered. */
export type Kept = { schedule: string; since: number; delivered: number };

const UNITS = { m: 60_000, h: 3_600_000, d: 86_400_000 } as const;

/** The part of a wake-up that decides when; a new prompt alone does not start it anew. */
export function scheduleOf(wake: Wake): string {
	if ("every" in wake) return `every ${wake.every}`;
	if ("once" in wake) return `once ${wake.once}`;
	return `at ${[...wake.at].sort().join(" ")} ${wake.zone} ${wake.days === undefined ? "" : [...wake.days].sort().join(" ")}`;
}

/** What is kept of a wake-up seen now: `kept` while its schedule is the same, else a start from now. */
export function keptNow(wake: Wake, kept: Kept | undefined, now: number): Kept {
	const schedule = scheduleOf(wake);
	return kept?.schedule === schedule ? kept : { schedule, since: now, delivered: "once" in wake ? 0 : now };
}

/** The time `wake` owes a delivery for at `now`, if any. */
export function owed(wake: Wake, { since, delivered }: Kept, now: number): number | undefined {
	const time = latest(wake, since, now);
	return time !== undefined && time <= now && time > delivered ? time : undefined;
}

function latest(wake: Wake, since: number, now: number): number | undefined {
	if ("once" in wake) return Date.parse(wake.once);
	if ("every" in wake) {
		const step = Number.parseInt(wake.every, 10) * UNITS[wake.every.at(-1) as keyof typeof UNITS];
		return since + Math.floor((now - since) / step) * step;
	}
	const today = Temporal.Instant.fromEpochMilliseconds(now).toZonedDateTimeISO(wake.zone).toPlainDate();
	// Seven days back reach the same weekday's later times.
	for (let back = 0; back <= 7; back++) {
		const day = today.subtract({ days: back });
		if (wake.days?.includes(DAYS[day.dayOfWeek % 7]!) === false) continue;
		const times = wake.at
			.map((at) => day.toZonedDateTime({ timeZone: wake.zone, plainTime: at }).epochMilliseconds)
			.filter((time) => time <= now);
		if (times.length > 0) return Math.max(...times);
	}
	return undefined;
}

/** What keeps a wake-up that has the right form from ever ringing, if anything. */
export function problem(wake: Wake): string | undefined {
	if ("once" in wake) return Number.isNaN(Date.parse(wake.once)) ? "no such date" : undefined;
	if ("every" in wake) return undefined;
	try {
		Temporal.Now.zonedDateTimeISO(wake.zone);
		return undefined;
	} catch {
		return "no such time zone";
	}
}
