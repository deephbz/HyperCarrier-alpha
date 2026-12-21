import type { ThreadSummary } from "../../src/shared/protocol.ts";
import { navigate } from "./nav.ts";
import { perfMark } from "./perf.ts";
import { href, parseRoute, type Route } from "./route.ts";


/** The shortcut modifier as the platform shows it: ⌘ on a Mac, Ctrl+ elsewhere. */
export const MOD = /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘" : "Ctrl+";

export function ago(ts: number | undefined, now = Date.now()): string {
	if (!ts) return "";
	const s = Math.max(0, Math.round((now - ts) / 1000));
	if (s < 45) return "now";
	const m = Math.round(s / 60);
	if (m < 60) return `${m}m`;
	const h = Math.round(m / 60);
	if (h < 24) return `${h}h`;
	const d = Math.round(h / 24);
	return `${d}d`;
}

export function clock(ts: number | undefined): string {
	if (!ts) return "";
	// 24-hour everywhere, as Rarebit's spec requires, so a message reads the same in the transcript and the panel.
	return new Date(ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
}

export function tokens(n: number | undefined): string {
	if (n === undefined) return "?";
	if (n < 1000) return String(n);
	if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)}k`;
	return `${(n / 1_000_000).toFixed(1)}M`;
}

export function money(n: number): string {
	if (n === 0) return "$0";
	if (n < 0.01) return "<$0.01";
	return `$${n.toFixed(2)}`;
}

export const ACTIVITY_LABEL: Record<ThreadSummary["activity"], string> = {
	idle: "idle",
	thinking: "thinking",
	streaming: "writing",
	tools: "running tools",
	retrying: "retrying",
	compacting: "compacting",
	waiting: "waiting on subthreads",
};

export function isBusy(t: ThreadSummary | undefined): boolean {
	return t !== undefined && t.activity !== "idle";
}

/**
 * Does this thread need the owner? The one Needs-you derivation over every ask source: a live signal first
 * (`attentionOf`), else its Arc Needs-you count. The notifier, the Dock count and Overview all read it. Only
 * positive evidence counts (domain.md attention rules).
 */
export function needsYou(t: ThreadSummary): string | undefined {
	return attentionOf(t)[0]?.reason ?? arcNeedsYou(t);
}

/** Closed and archived threads keep history but never need owner attention. */
export function isAttentionEligible(t: ThreadSummary): boolean {
	return !t.closed && !t.archived;
}

/** Closed and archived Sessions never need attention from their kept Arc. */
export function arcNeedsCount(t: ThreadSummary): number {
	return isAttentionEligible(t) ? t.arc?.needsYou ?? 0 : 0;
}

export function arcNeedsYou(t: ThreadSummary): string | undefined {
	const count = arcNeedsCount(t);
	return count > 0 ? `Arc: ${count} need you` : undefined;
}

/**
 * Every positive signal that the owner is needed, each naming the authority it came from. Closed and archived threads never
 * need the owner: their kept reasons and last errors are history (`closedState`), so Sidebar, Overview and the notifier
 * all see none.
 */
export function attentionOf(t: ThreadSummary): { source: string; reason: string }[] {
	if (!isAttentionEligible(t)) return [];
	const out: { source: string; reason: string }[] = [];
	if (t.lastError) out.push({ source: "error", reason: t.lastError });
	// 2026-10-25: Team and Rarebit signals are retired. Old nodes can still send them.
	for (const a of t.attention ?? []) if (!["team", "rarebit"].includes(a.source.toLowerCase())) out.push(a);
	return out;
}

/** What a closed thread last reported (its kept parked or stopped reason, else its last error), shown as history. */
export function closedState(t: ThreadSummary): string | undefined {
	return t.attention?.[0]?.reason ?? t.lastError;
}

// route.ts is the canonical home for route helpers; this re-export is a temporary bridge until the Arc v2 freeze lifts.
export { href, parseRef, parseRoute, threadRef, type Route } from "./route.ts";

export function hashRoute(): Route {
	return parseRoute(location.hash);
}

/** The event that opens the Session palette with a query (App listens); a reference that resolves to nothing offers it. */
export const FIND_SESSIONS = "ampi:find-sessions";
export function findSessions(query: string): void {
	window.dispatchEvent(new CustomEvent(FIND_SESSIONS, { detail: query }));
}

export function go(host?: string, thread?: string, opts: { entry?: string; panel?: string } = {}): void {
	if (thread) perfMark("switch-start");
	navigate(host ? (thread ? href.thread(host, thread, opts) : `#/h/${encodeURIComponent(host)}`) : "#/");
}

/**
 * Centers `item` in the scrolling `list` and scrolls nothing else. `scrollIntoView` also scrolls each ancestor, and a
 * clipped app shell then shifts the whole page with no way back.
 */
export function centerInList(list: HTMLElement, item: HTMLElement): void {
	let top = 0, node: Element | null = item;
	while (node instanceof HTMLElement && node !== list && node !== list.offsetParent) { top += node.offsetTop; node = node.offsetParent; }
	if (node !== list) top -= list.offsetTop + list.clientTop;
	list.scrollTop = top - (list.clientHeight - item.offsetHeight) / 2;
}
