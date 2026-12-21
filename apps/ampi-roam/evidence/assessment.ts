// Rarebit owns the message selection shared by the reader, Find and chapter construction.
import type { EvidenceRow } from "./projection.ts";

/** Roam identifies relays structurally. Preserve unlabelled Durable inputs without claiming a human sent them. */
export function rarebit(row: EvidenceRow) {
	return (
		row.role === "assistant" ||
		(row.role === "user" && (row.author === "person" || row.author === "unattributed"))
	);
}

/** An owner message: a person's input, or an unlabelled one (Rarebit's □), the stops Prev and Next move between. */
export function ownerInput(row: EvidenceRow) {
	return row.role === "user" && rarebit(row);
}

export function question(row: EvidenceRow) {
	return (row.author === "person" || row.outcome === "stop") && /[?？][\s*_`]*$/.test(row.prose);
}

/** Only direct wording at the end of an assistant stop. It is never a pending request or a decision. */
export function requestLine(row: EvidenceRow) {
	if (row.outcome !== "stop") return;
	const line = row.prose.trimEnd().split("\n").at(-1)?.trim();
	if (
		line &&
		/^(?:please |(?:can|could|would) you (?:please )?)(?:approve|confirm|choose|decide|authorize|select|provide)\b/i.test(
			line,
		)
	)
		return line;
}

export function matches(row: EvidenceRow, filter: string) {
	const term = filter.trim().toLowerCase();
	return (
		!term ||
		[row.prose, row.label, row.kind, `#${row.source.entry}`].some((value) =>
			value.toLowerCase().includes(term),
		)
	);
}

/**
 * Only attach a citation to text from one entry, never a stitched or abbreviated selection: its literal source, or
 * the words the reader sees where the entry is drawn as Markdown (`rendered`: the entry's whole drawn text, read in
 * place as the transcript quote reads it, annotation/transcript.ts), when the selection crosses formatting.
 */
export function quote(row: EvidenceRow, selection: string, rendered?: string) {
	if (!selection.trim() || !(row.prose.includes(selection) || rendered?.includes(selection))) return;
	const { session, conversation, origin, entry } = row.source;
	return `${selection}\n\n— Session ${session} · conversation ${origin} · entry #${entry}${String(origin) === conversation ? "" : ` · via ${conversation}`}`;
}

export function accounting(rows: readonly EvidenceRow[]) {
	const timed = rows.filter((r) => r.time !== undefined);
	const calls = rows.filter((r) => r.kind === "pi.assistant");
	const measured = calls.filter((r) => r.tokens !== undefined);
	return {
		start: timed[0]?.time,
		end: timed.at(-1)?.time,
		tokens: measured.length ? measured.reduce((sum, r) => sum + r.tokens!, 0) : undefined,
		missing: calls.length - measured.length,
	};
}
