/** Quotes are free draft text; appending leaves the rest of the draft unchanged. */
export function appendDraftQuote<D extends { text: string }>(draft: D, selection: string, note: string): D {
	if (!selection.trim()) return draft;
	const quote = selection
		.replace(/\r\n?/g, "\n")
		.split("\n")
		.map((line) => "> " + line)
		.join("\n");
	const separator = !draft.text || draft.text.endsWith("\n\n") ? "" : draft.text.endsWith("\n") ? "\n" : "\n\n";
	return {
		...draft,
		text: draft.text + separator + quote + "\n\n" + (note.trim() ? note.trim() + "\n\n" : ""),
	};
}

/** The last segment alone decides the separator. A chip counts as nonempty text without a newline. */
export function quoteSuffix(value: readonly (string | object)[], selection: string, note: string): string {
	const last = value.at(-1);
	const text = typeof last === "string" ? last : last ? "\ufffc" : "";
	return appendDraftQuote({ text }, selection, note).text.slice(text.length);
}
