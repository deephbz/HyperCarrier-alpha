import { memo, useMemo, useState } from "react";
import { formatBytes, useFullEntry } from "./EntryBody.tsx";
import { Markdown } from "./Markdown.tsx";

export const ThinkingBlock = memo(function ThinkingBlock({
	text,
	clipped = false,
	host,
	threadId,
	entryId,
	blockIndex,
	inline = false,
}: {
	text: string;
	clipped?: boolean;
	host: string;
	threadId: string;
	entryId: string;
	blockIndex: number;
	/** True when this thinking block is the sole item inside an opened Chat-mode run: render directly without a redundant nested header. */
	inline?: boolean;
}) {
	const [open, setOpen] = useState(inline);
	const expanded = inline || open;
	const { entry: full, loading, error, retry } = useFullEntry(host, threadId, entryId, expanded && clipped);
	const fullText = useMemo(() => {
		if (!full || full.kind !== "assistant") return undefined;
		const at = full.blocks[blockIndex];
		if (at && at.type === "thinking" && at.text.startsWith(text)) return at.text;
		// Chat mode (tool-runs.ts) splits assistant blocks across steps, shifting local indexes.
		const match = full.blocks.find((b) => b.type === "thinking" && b.text.startsWith(text));
		if (match && match.type === "thinking") return match.text;
		const only = full.blocks.filter((b) => b.type === "thinking");
		return only.length === 1 && only[0]!.type === "thinking" ? only[0]!.text : undefined;
	}, [full, blockIndex, text]);

	const activeText = fullText ?? text;
	const body = (
		<div className="thinking-body">
			{loading && (
				<div className="entry-inline-status" role="status">
					<span className="spinner" /> Loading full thinking…
				</div>
			)}
			{error && (
				<div className="entry-inline-error" role="alert">
					<span>Could not load full thinking: {error}</span>
					<button type="button" className="btn ghost small" onClick={retry}>Retry</button>
				</div>
			)}
			<Markdown text={activeText} className="thinking-md" />
		</div>
	);

	if (inline) {
		return <div className="thinking thinking-inline">{body}</div>;
	}

	return (
		<details
			className="thinking"
			open={open}
			onToggle={(e) => {
				const next = e.currentTarget.open;
				if (next !== open) setOpen(next);
			}}
		>
			<summary
				className="disclosure"
				onClick={(e) => {
					e.preventDefault();
					setOpen((v) => !v);
				}}
			>
				<span className="thinking-label">Thinking</span>
				{clipped && !fullText && !open && <span className="thinking-meta">full trace</span>}
				{open && fullText && <span className="thinking-meta">{formatBytes(fullText.length)}</span>}
			</summary>
			{open && body}
		</details>
	);
});
