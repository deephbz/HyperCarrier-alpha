// Which asks of a board wait for its owner. The board is an HTML widget; its state holds
//   "entry:<key>": { kind: "choose" | "do", by?, from?, stalls? }   an ask: its last day, its first day (YYYY-MM-DD),
//                                                                   and what stands still without an answer
//                                                                   (or "x:entry:<key>")
//   "said:<key>":  { option?, at }                                  the owner's answer, and when
// An ask without `by` and `stalls` presses nobody and never counts. One counts from its first day, else from a week
// before its last, else at once, until an answer closes it. The board's page counts by the same rule.
import type { Board } from "./config.ts";

const DAY_MS = 864e5;

type Entry = { readonly kind?: unknown; readonly by?: unknown; readonly from?: unknown; readonly stalls?: unknown };
type Said = { readonly option?: unknown; readonly at?: unknown };
export type Answers = Pick<Board, "open" | "later">;

const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const record = (value: unknown): Record<string, unknown> =>
	typeof value === "object" && value !== null ? { ...value } : {};
const text = (value: unknown) => (typeof value === "string" && value !== "" ? value : undefined);
const parsed = (value: unknown) => {
	const at = Date.parse(text(value) ?? "");
	return Number.isNaN(at) ? undefined : at;
};
/** `ms`'s day in `zone`, as `sv-SE` writes dates. */
const dayIn = (ms: number, zone: string) => new Intl.DateTimeFormat("sv-SE", { timeZone: zone }).format(ms);

/** Whether `zone` names a time zone. */
export function isZone(zone: string): boolean {
	try {
		dayIn(0, zone);
		return true;
	} catch {
		return false;
	}
}

/** The day each open, pressing ask of the board's state starts to count: "" for at once. */
export function askDays(state: Readonly<Record<string, unknown>>, { open = [], later }: Answers): string[] {
	const days: string[] = [];
	for (const [key, value] of Object.entries(state)) {
		const ask = /^(?:x:)?entry:(.+)$/.exec(key)?.[1];
		if (ask === undefined) continue;
		const { kind, by, from, stalls }: Entry = record(value);
		if ((kind !== "choose" && kind !== "do") || (!by && !stalls)) continue;
		const { option, at }: Said = record(state[`said:${ask}`]);
		const due = parsed(by);
		if (later !== undefined && option === later.answer) {
			// Back after its days, but never later than the day before its last.
			const back = dayIn((parsed(at) ?? 0) + later.days * DAY_MS, later.zone);
			days.push(due === undefined ? back : [back, dayOf(due - DAY_MS)].sort()[0]!);
		} else if (!option || open.includes(String(option)))
			days.push(text(from) ?? (due === undefined ? "" : dayOf(due - 7 * DAY_MS)));
	}
	return days.sort();
}

/** How many of `days` count on `today`. */
export const countOn = (days: readonly string[], today: string) => days.filter((day) => day <= today).length;

/** `at`'s day where the reader is. */
export const localDay = (at: Date) => dayOf(at.getTime() - at.getTimezoneOffset() * 6e4);
