// Live tasks, resolved policy and committed summaries are separate facts. Never render native error payloads.
import type { LiveState } from "@earendil-works/p4/v1/web";
import type { Snapshot } from "./contract.ts";

function trigger(value?: string) {
	switch (value) {
		case "threshold":
			return "threshold";
		case "manual":
			return "manual";
		case "overflow":
			return "overflow";
		default:
			return "unknown trigger";
	}
}
const count = (value: number) => value.toLocaleString("en-US");
function limits(s: Snapshot) {
	if (!s.enabled || !s.window || s.reserveTokens === undefined) return;
	const blocking = s.window - s.reserveTokens;
	const background = s.backgroundTokens ? blocking - s.backgroundTokens : undefined;
	return { blocking, background };
}
function thresholds(s: Snapshot) {
	if (!s.enabled) return;
	const values = limits(s);
	if (!values) return "Thresholds unknown.";
	const background =
		values.background !== undefined
			? `Background above ${count(values.background)}`
			: s.backgroundTokens === 0
				? "Background off"
				: "Background threshold unknown";
	return `${background} · blocking above ${count(values.blocking)} tokens.`;
}
const compact = new Intl.NumberFormat("en-US", { notation: "compact", maximumSignificantDigits: 3 });
const short = (n: number) => compact.format(n).toLowerCase();
/** Text reports overflow. Only the drawn width saturates at the end of the track. */
export function gauge(s?: Snapshot) {
	if (!s?.window || s.estimated === undefined) return;
	const capacity = s.window;
	const percent = (100 * s.estimated) / capacity;
	const values = limits(s);
	const tick = (n?: number) =>
		n !== undefined && n >= 0 && n <= capacity ? (n * 100) / capacity : undefined;
	const background = tick(values?.background),
		blocking = tick(values?.blocking);
	const label =
		percent > 0 && percent < 1
			? "<1%"
			: percent < 100 && percent > 99
				? ">99%"
				: percent > 100 && percent < 101
					? ">100%"
					: `${Math.round(percent)}%`;
	const description = [
		`Estimated committed context: ${count(s.estimated)} of ${count(capacity)} tokens (${label})`,
		background === undefined ? undefined : `background above ${count(values!.background!)}`,
		blocking === undefined ? undefined : `blocking above ${count(values!.blocking)}`,
	]
		.filter(Boolean)
		.join(", ");
	return {
		label,
		description,
		amount: `≈${short(s.estimated)} / ${short(capacity)}`,
		width: Math.min(100, Math.max(0, percent)),
		background,
		blocking,
	};
}

// The figures' short form, as Pi Roam's composer figures write tokens (980, 9.3K, 382K, 1.1M).
const tokens = new Intl.NumberFormat("en-US", {
	notation: "compact",
	maximumFractionDigits: 1,
	maximumSignificantDigits: 3,
	roundingPriority: "lessPrecision",
});
export const shortTokens = (n: number) => tokens.format(n);

/** Where automatic compaction starts and how far the committed context is from it. */
export type Progress = {
	/** The state the composer chip names; `idle` draws only the figures. */
	state: "idle" | "active" | "failed" | "paused" | "off" | "unknown";
	/** First token count at which a background compaction can start: the applied trigger, else native. */
	at?: number;
	used?: number;
	/** used / at, clamped to [0, 1] for drawing only. */
	share?: number;
	/** The popover's headline: "18K to go", "Due", "Compacting", "Paused", "Failed", "Off". */
	headline: string;
	/** The chip's text: "382K/400K", or a state word. */
	chip: string;
	/** One sentence for assistive technology and the chip's title. */
	description: string;
};

/**
 * Native background compaction checks strictly above `blocking - backgroundTokens`; the applied budget sets that to
 * T - 1, so its first crossing is T. `trigger` is the applied budget's T, which wins when present.
 */
export function progress(
	live: LiveState | undefined,
	s: Snapshot | undefined,
	{ trigger, paused }: { trigger?: number; paused?: boolean } = {},
): Progress {
	const active = (live?.compactions?.length ?? 0) > 0;
	const values = s ? limits(s) : undefined;
	const at =
		trigger ?? (values ? (values.background ?? values.blocking) + 1 : undefined);
	const used = s?.estimated;
	const share = at && used !== undefined ? Math.min(1, Math.max(0, used / at)) : undefined;
	const state: Progress["state"] = active
		? "active"
		: paused
			? "paused"
			: live?.compactionFailure
				? "failed"
				: s?.enabled === false
					? "off"
					: s?.enabled === undefined || at === undefined
						? "unknown"
						: "idle";
	const figures = used !== undefined && at !== undefined ? `${shortTokens(used)}/${shortTokens(at)}` : undefined;
	const word = { active: "Compacting", paused: "Paused", failed: "Failed", off: "Off", unknown: "–", idle: "" }[state];
	const left = used !== undefined && at !== undefined ? at - used : undefined;
	const headline =
		state !== "idle" ? word : left === undefined ? "–" : left <= 0 ? "Due" : `${shortTokens(left)} to go`;
	const description = [
		"Auto Compact",
		state === "idle" ? undefined : word,
		used === undefined ? undefined : `about ${count(used)} tokens used`,
		at === undefined || state === "off" ? undefined : `compacts at ${count(at)}`,
	]
		.filter(Boolean)
		.join(", ");
	return {
		state,
		...(at !== undefined && { at }),
		...(used !== undefined && { used }),
		...(share !== undefined && { share }),
		headline,
		chip: state === "idle" ? (figures ?? "–") : state === "unknown" ? (figures ?? "–") : word,
		description,
	};
}

export function display(live: LiveState | undefined, s?: Snapshot) {
	const active = live?.compactions ?? [];
	const primary = active.find((t) => t.blocking) ?? active[0];
	const failure = live?.compactionFailure;
	const auto = s?.enabled === undefined ? "Auto unknown" : s.enabled ? "Auto on" : "Auto off";
	const label = primary
		? `Compacting · ${primary.blocking ? "blocking" : "nonblocking"}${primary.retry ? " · retry scheduled" : ""}`
		: failure
			? "Compaction failed"
			: `Context · ${auto}`;
	const tasks = active.map((t) => {
		const retry = t.retry ? ` · retry scheduled for ${new Date(t.retry.at).toLocaleTimeString()}` : "";
		return `Task #${t.taskId} · ${trigger(t.trigger)} · ${t.blocking ? "blocking generation" : "nonblocking"} · attempt ${t.attempt}${retry}`;
	});
	const retained = failure
		? `Last failure · ${trigger(failure.trigger)} · task #${failure.taskId}. Stays until a compaction produces a summary.`
		: undefined;
	const lines: string[] = [];
	if (s) {
		lines.push(`Native compaction · ${auto}${s.model ? ` · ${s.model}` : ""}`);
		const context = [
			s.estimated === undefined ? undefined : `Estimate ≈${count(s.estimated)} tokens`,
			s.window ? `window ${count(s.window)}` : undefined,
			s.through === undefined ? undefined : `through #${s.through}`,
		].filter(Boolean);
		if (context.length) lines.push(context.join(" · "));
		const limits = thresholds(s);
		if (limits) lines.push(limits);
		if (s.enabled === true) {
			if (s.reserveTokens !== undefined) lines.push(`Answer reserve ${count(s.reserveTokens)} tokens.`);
			lines.push(
				"Before a request, Durable counts planned system text too. Threshold compaction needs a valid cut. Overflow can also trigger compaction.",
			);
		} else if (s.enabled === false)
			lines.push("Threshold and overflow compaction are off. Manual compaction is separate.");
		if (s.keepRecentTokens !== undefined)
			lines.push(`Recent context target ≈${count(s.keepRecentTokens)} tokens.`);
	}
	// The committed summary is the conversation's last compaction; the panel shows it beside the planner receipt.
	const last = s?.last
		? `Last summary #${s.last.entry}${s.last.reason ? ` · ${trigger(s.last.reason)}` : ""}${s.last.firstKept === undefined ? "" : ` · first kept #${s.last.firstKept}`}`
		: undefined;
	return {
		label,
		tasks,
		retained,
		lines,
		last,
		state: primary ? "active" : failure ? "failed" : "idle",
		meter: gauge(s),
	};
}
