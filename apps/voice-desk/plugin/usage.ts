// Voice usage counted from the Mac app's logs (~/Library/Logs/PiVoice*.log): times and tool names, never what was said.
import { execFile } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { EpochMs } from "@earendil-works/pi-roam/v1";

export type Tally = { seconds: number; liveSeconds: number; duplexSeconds: number; gemini4Seconds: number; calls: number; messages: number };

const none = (): Tally => ({ seconds: 0, liveSeconds: 0, duplexSeconds: 0, gemini4Seconds: 0, calls: 0, messages: 0 });
/** What the Mac app calls its engines in the log. */
const ENGINES: Record<string, keyof Tally | undefined> = { live: "liveSeconds", duplex: "duplexSeconds", gemini4: "gemini4Seconds" };
const dayOf = (at: number) => new Date(at).toLocaleDateString("sv");

/** `running`: whether the Mac app runs now; only then can a call with no end line still be open. */
export function count(log: string, now: number, running: boolean) {
	const days = new Map<string, Tally>();
	const total = none();
	let since: EpochMs | null = null;
	let last = 0;
	let open: { at: number; engine: keyof Tally | undefined } | undefined;
	const add = (at: number, more: Partial<Tally>) => {
		const day = days.get(dayOf(at)) ?? none();
		days.set(dayOf(at), day);
		for (const key of Object.keys(more) as (keyof Tally)[]) {
			day[key] += more[key] ?? 0;
			total[key] += more[key] ?? 0;
		}
	};
	const recent = { fiveHours: 0, week: 0 };
	/** Live seconds of the call from `from` to `to` inside the last `hours` before now. */
	const within = (from: number, to: number, hours: number) =>
		Math.max(0, Math.round((to - Math.max(from, now - hours * 3_600_000)) / 1000));
	const close = (at: number) => {
		if (open === undefined) return;
		const seconds = Math.max(0, Math.round((at - open.at) / 1000));
		add(open.at, { calls: 1, seconds, ...(open.engine && { [open.engine]: seconds }) });
		if (open.engine === "liveSeconds") {
			recent.fiveHours += within(open.at, at, 5);
			recent.week += within(open.at, at, 7 * 24);
		}
		open = undefined;
	};
	for (const line of log.split("\n")) {
		const match = /^(\d{4}-\d\d-\d\dT[\d:]+Z) (.*)$/.exec(line);
		if (match === null) continue;
		const at = Date.parse(match[1] as string);
		const text = match[2] as string;
		since ??= at as EpochMs;
		if (text === "app started") close(last); // the app quit in a call: it ended with the last line before
		else if (text.startsWith("call started: ")) {
			close(last);
			open = { at, engine: ENGINES[text.slice("call started: ".length)] };
		} else if (text === "call ended") close(at);
		else if (/^tool (send_to_session|start_session)$/.test(text)) add(at, { messages: 1 });
		else if (/^tool failed (send_to_session|start_session)$/.test(text)) add(at, { messages: -1 });
		last = at;
	}
	const inCall = open !== undefined && running;
	close(inCall ? now : last);
	const rows = [...days].map(([day, tally]) => ({ day, ...tally })).sort((a, b) => b.day.localeCompare(a.day));
	return { since, inCall, total, recent, days: rows };
}

/** Whether the Mac app runs. */
const running = () => new Promise<boolean>((done) => execFile("/usr/bin/pgrep", ["-x", "PiVoice"], (error) => done(error === null)));

export async function readUsage() {
	const folder = join(homedir(), "Library/Logs");
	// Archived logs are named PiVoice-<time>.log, which sorts before PiVoice.log and by time.
	const files = (await readdir(folder)).filter((name) => /^PiVoice(-.+)?\.log$/.test(name)).sort();
	const logs = await Promise.all(files.map((name) => readFile(join(folder, name), "utf8")));
	return count(logs.join("\n"), Date.now(), await running());
}
