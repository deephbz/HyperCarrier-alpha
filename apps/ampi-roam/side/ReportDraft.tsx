// Purpose: the Reports pane's way into Coding's composer. A side pane gets no handle on the composer (Roam gives
// `ComposerHandle` only to the view that places it), so this composer part (slot "below", rendering nothing) takes the
// pane's draft additions and appends them at the end of its draft, as annotation/draft.ts `quoteSuffix` does. It
// never sends: the person reads, edits and sends the draft from the composer.
// Storage: page memory only, scoped per person, session and conversation. It holds only a pending addition (the
// quoted passage, the person's comment and the source record of `draftOf`), never other report text. An addition
// waits there only while no composer of its conversation is mounted; the Reports pane drops its session's held
// additions when it unmounts (the session view closing), and a page load drops them all. A held addition reaches
// only a composer of its own person, session and conversation. An insert the composer refuses is retried only when a
// composer of that address mounts again, at most `DRAFT_ATTEMPTS` times in all; then the pane shows it to copy.
import { Composer } from "@earendil-works/elanor-react";
import { useMe } from "@earendil-works/pi-roam/v1/web";
import type { ComposerButtonProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { useLayoutEffect, useState, useSyncExternalStore } from "react";
import type { DraftOutcome } from "../artifacts/Comment.tsx";
import type { DraftAddition } from "../artifacts/feedback.ts";
import { quoteSuffix } from "../annotation/draft.ts";

/** Whose draft an addition is for: the person, the session and the conversation the composer writes to. */
export type DraftAddress = { readonly person: string; readonly session: string; readonly conversation: string };

type Take = (addition: DraftAddition, focus: boolean) => boolean;
const keyOf = ({ person, session, conversation }: DraftAddress) => JSON.stringify([person, session, conversation]);

/** How many inserts an addition gets before it is given up (`failedFor`): each a taker's try, never a store change. */
export const DRAFT_ATTEMPTS = 3;
// `tried`: the composers (by their mount's token) that refused it; one mount tries an addition at most once, even when
// its effect runs again (React's StrictMode replay, a new actions object).
type Held = { readonly addition: DraftAddition; readonly attempts: number; readonly tried: readonly object[] };
type Taker = { readonly take: Take; readonly owner: object };
// Held and given-up additions by session, then by address: dropping a session's is one delete each.
const held = new Map<string, Map<string, readonly Held[]>>();
const failed = new Map<string, Map<string, readonly DraftAddition[]>>();
const takers = new Map<string, Set<Taker>>();
const listeners = new Set<() => void>();
// Only the panes listen (`useHeldCount`, `useFailed`); a taker never does, so a store change never wakes a drain.
const changed = () => {
	for (const listener of listeners) listener();
};
const NONE: readonly DraftAddition[] = [];

/** File `rest` under `key` again, each given up once it has had `DRAFT_ATTEMPTS` tries. No notice: the caller's. */
function refile(session: string, key: string, rest: readonly Held[]) {
	const keep = rest.filter((entry) => entry.attempts < DRAFT_ATTEMPTS);
	const gaveUp = rest.filter((entry) => entry.attempts >= DRAFT_ATTEMPTS).map((entry) => entry.addition);
	if (keep.length) {
		const place = held.get(session) ?? new Map<string, readonly Held[]>();
		held.set(session, place);
		place.set(key, [...(place.get(key) ?? []), ...keep]);
	}
	if (gaveUp.length) {
		const place = failed.get(session) ?? new Map<string, readonly DraftAddition[]>();
		failed.set(session, place);
		place.set(key, [...(place.get(key) ?? []), ...gaveUp]);
	}
}

/**
 * Append `addition` to the draft at `address`: at once to a mounted composer of it (focused after it, inside the
 * press's handler, so a phone raises its keyboard), else held until one mounts. Each failed insert is an attempt.
 */
export function offerDraft(address: DraftAddress, addition: DraftAddition): DraftOutcome {
	const key = keyOf(address);
	const tried: object[] = [];
	// A snapshot: an insert can render the composer again at once, replacing its taker in the live set.
	for (const { take, owner } of [...(takers.get(key) ?? [])]) {
		if (tried.includes(owner)) continue;
		if (take(addition, true)) return "added";
		tried.push(owner);
	}
	refile(address.session, key, [{ addition, attempts: tried.length, tried }]);
	changed();
	return "held";
}

/** Forget every addition held or given up for `session` (its view closed). */
export function dropHeld(session: string) {
	const had = held.delete(session);
	if (failed.delete(session) || had) changed();
}

/** How many additions wait for the composer at `address`. */
export function heldCount(address: DraftAddress): number {
	return held.get(address.session)?.get(keyOf(address))?.length ?? 0;
}

/** The additions at `address` given up after `DRAFT_ATTEMPTS` failed inserts, for the person to copy instead. */
export function failedFor(address: DraftAddress): readonly DraftAddition[] {
	return failed.get(address.session)?.get(keyOf(address)) ?? NONE;
}

/** Forget the given-up additions at `address` (the person copied or dismissed them). */
export function dismissFailed(address: DraftAddress) {
	if (failed.get(address.session)?.delete(keyOf(address))) changed();
}

const subscribe = (listener: () => void) => {
	listeners.add(listener);
	return () => listeners.delete(listener);
};

/** `heldCount`, live. */
export function useHeldCount(address: DraftAddress | undefined): number {
	return useSyncExternalStore(subscribe, () => (address ? heldCount(address) : 0));
}

/** `failedFor`, live. */
export function useFailed(address: DraftAddress | undefined): readonly DraftAddition[] {
	return useSyncExternalStore(subscribe, () => (address ? failedFor(address) : NONE));
}

/** The composer part: registers this composer as its address's taker and takes what waits for it. */
export function ReportDraft({ where }: ComposerButtonProps) {
	const me = useMe();
	const { session, conversation, workspace } = where;
	// Only a person's composer inside a session's own workspace, as TranscriptQuote.
	if (me?.kind !== "person" || !session || !conversation || workspace !== session) return null;
	const address = { person: me.person, session, conversation };
	return <Taker key={keyOf(address)} address={address} />;
}

function Taker({ address }: { address: DraftAddress }) {
	const actions = Composer.useActions();
	// This mount's token: kept across its effect's replays, new for a composer mounted again.
	const [owner] = useState<object>(() => ({}));
	useLayoutEffect(() => {
		const key = keyOf(address);
		const take: Take = (addition, focus) => {
			const text = quoteSuffix(actions.getValue(), addition.quote, addition.note);
			if (!text || !actions.insert(text, { at: "end" })) return false;
			if (focus) actions.focus({ at: "end" });
			return true;
		};
		const set = takers.get(key) ?? new Set<Taker>();
		takers.set(key, set);
		const entry = { take, owner };
		set.add(entry);
		// What waited for this composer: taken out of the store first (so an insert that renders this composer again,
		// re-running this effect, finds nothing to take twice), appended in order without taking the focus, and the
		// failures filed again with one more attempt each. Only a taker's mount drains; nothing here notifies a taker.
		const session = held.get(address.session);
		const waiting = session?.get(key);
		if (session && waiting?.length) {
			session.delete(key);
			if (!session.size) held.delete(address.session);
			const rest = waiting.flatMap((wait) =>
				wait.tried.includes(owner)
					? [wait]
					: take(wait.addition, false)
						? []
						: [{ addition: wait.addition, attempts: wait.attempts + 1, tried: [...wait.tried, owner] }],
			);
			refile(address.session, key, rest);
			changed();
		}
		return () => {
			set.delete(entry);
			if (!set.size) takers.delete(key);
		};
		// The address is the key of this component: it never changes while mounted.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [actions, owner]);
	return null;
}
