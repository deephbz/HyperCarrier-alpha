// The one text clip for the hub and the web app. An inline `s.slice(0, n) + "…"` can cut between the two UTF-16 units of
// a surrogate pair and leave a lone half that renders as a replacement glyph (51f1c33b0); scripts/lint-casts.cjs
// counts each inline clip and names this helper instead.

const isHighSurrogate = (unit: number) => unit >= 0xd800 && unit <= 0xdbff;

/** The first `max` UTF-16 units of `text`, one fewer when the cut would split a surrogate pair. */
export function headUnits(text: string, max: number): string {
	if (text.length <= max) return text;
	const end = max > 0 && isHighSurrogate(text.charCodeAt(max - 1)) ? max - 1 : Math.max(0, max);
	return text.slice(0, end);
}

/** `text` when it fits in `max` units; otherwise its head and `…`, at most `max` units, never splitting a pair. */
export const clipUnits = (text: string, max: number): string => (text.length > max ? `${headUnits(text, max - 1)}…` : text);
