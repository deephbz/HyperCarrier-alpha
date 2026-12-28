// Days as `YYYY-MM-DD`, always whole: no clock and no zone after the first step. Moments are shown in the reader's zone.
const DAY = 864e5;
const LOCALE = "en-GB";
const atNoon = (day: string) => Date.parse(`${day}T12:00Z`);

export const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
export const add = (day: string, n: number) => iso(atNoon(day) + n * DAY);
export const gap = (from: string, to: string) => Math.round((atNoon(to) - atNoon(from)) / DAY);
/** Monday is 0. */
export const weekday = (day: string) => (new Date(atNoon(day)).getUTCDay() + 6) % 7;
export const monday = (day: string) => add(day, -weekday(day));
export const firstOf = (day: string) => `${day.slice(0, 8)}01`;
export const days = (from: string, n: number) => Array.from({ length: n }, (_, i) => add(from, i));

/** A moment in the reader's zone, `YYYY-MM-DDTHH:MM:SS`; one without a zone stays as it is. */
export const local = (moment: string | undefined) =>
	!moment ? "" : moment.endsWith("Z") ? new Date(moment).toLocaleString("sv").replace(" ", "T") : moment.slice(0, 19);
export const today = () => new Date().toLocaleDateString("sv");
export const minutesNow = () => {
	const now = new Date();
	return now.getHours() * 60 + now.getMinutes();
};

export const written = (day: string, how: Intl.DateTimeFormatOptions) =>
	new Date(atNoon(day)).toLocaleDateString(LOCALE, { timeZone: "UTC", ...how });
/** "4 Jan", with its year where that is not plain. */
export const short = (day: string, now = today()) => {
	const plain = day.slice(0, 4) === now.slice(0, 4) || Math.abs(gap(day, now)) < 120;
	return written(day, { day: "numeric", month: "short", ...(plain ? {} : { year: "numeric" }) });
};
export const dayName = (day: string) => written(day, { weekday: "short" });
export const span = (from: string, to: string) => `${from.slice(0, 7) === to.slice(0, 7) ? +from.slice(8) : short(from)}–${short(to)}`;
export const clock = (minutes: number) => `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, "0")}`;
