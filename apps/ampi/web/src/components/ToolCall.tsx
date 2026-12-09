import { memo, type ReactNode, useEffect, useMemo, useState } from "react";
import type { ToolArgsPreview } from "../../../src/shared/protocol.ts";
import { toolCallState } from "../../../src/shared/tool-state.ts";
import { formatBytes, useFullEntry } from "./EntryBody.tsx";
import { useRevealOpen } from "./reveal-open.ts";
import { ToolElapsed } from "./ToolElapsed.tsx";

export type ToolResult = {
	text: string;
	isError: boolean;
	truncated?: boolean;
	/** The tool-result entry, for a link that targets it and on-demand full reads. */
	entry?: string;
	clipped?: boolean;
	clippedBytes?: number;
};
export type LiveSlot = { status: "pending" | "running" | "done"; output?: string };

export function Diff({ patch }: { patch: string }) {
	const lines = patch.split("\n").filter((line) => !line.startsWith("Index:") && !line.startsWith("===="));
	return (
		<div className="diff">
			{lines.map((line, i) => (
				<div
					key={i}
					className={
						line.startsWith("+++") || line.startsWith("---")
							? "hunk"
							: line.startsWith("+")
								? "add"
								: line.startsWith("-")
									? "del"
									: line.startsWith("@@")
										? "hunk"
										: ""
					}
				>
					{line || " "}
				</div>
			))}
		</div>
	);
}

export function editPatch(edits: NonNullable<ToolArgsPreview["edits"]>): string {
	const out: string[] = [];
	for (const edit of edits) {
		out.push("@@");
		for (const line of edit.oldText.split("\n")) out.push(`-${line}`);
		for (const line of edit.newText.split("\n")) out.push(`+${line}`);
	}
	return out.join("\n");
}

function lineCount(text: string): number {
	if (!text) return 0;
	return text.replace(/\n$/, "").split("\n").length;
}

function tryParseJson(text: string | undefined): unknown | undefined {
	if (!text) return undefined;
	const trimmed = text.trim();
	if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return undefined;
	try {
		return JSON.parse(trimmed);
	} catch {
		return undefined;
	}
}

function CopyBtn({ text }: { text: string }) {
	const [copied, setCopied] = useState(false);
	return (
		<button
			type="button"
			className="tool-mini-btn"
			onClick={() => {
				void navigator.clipboard?.writeText(text).then(() => {
					setCopied(true);
					setTimeout(() => setCopied(false), 1200);
				}).catch(() => {});
			}}
		>
			{copied ? "Copied" : "Copy"}
		</button>
	);
}

function StructuredValue({ value, depth = 0 }: { value: unknown; depth?: number }) {
	if (value === null || value === undefined) return <span className="tool-kv-null">null</span>;
	if (typeof value === "boolean" || typeof value === "number") return <span className="tool-kv-prim">{String(value)}</span>;
	if (typeof value === "string") {
		if (value.includes("\n")) return <div className="tool-kv-multiline">{value}</div>;
		return <span className="tool-kv-str">{value}</span>;
	}
	if (Array.isArray(value)) {
		if (value.length === 0) return <span className="tool-kv-null">[]</span>;
		if (value.every((v) => typeof v === "string" || typeof v === "number" || typeof v === "boolean")) {
			return (
				<div className="tool-kv-chips">
					{value.map((v, i) => <code key={i} className="tool-kv-chip">{String(v)}</code>)}
				</div>
			);
		}
		return (
			<div className="tool-kv-list">
				{value.map((item, i) => (
					<div key={i} className="tool-kv-item">
						<div className="tool-kv-index">#{i + 1}</div>
						<StructuredValue value={item} depth={depth + 1} />
					</div>
				))}
			</div>
		);
	}
	if (typeof value === "object") {
		const entries = Object.entries(value as Record<string, unknown>);
		if (entries.length === 0) return <span className="tool-kv-null">{"{}"}</span>;
		return (
			<dl className={`tool-kv-grid${depth > 0 ? " nested" : ""}`}>
				{entries.map(([k, v]) => (
					<div key={k} className="tool-kv-row">
						<dt>{k}</dt>
						<dd><StructuredValue value={v} depth={depth + 1} /></dd>
					</div>
				))}
			</dl>
		);
	}
	return <span>{String(value)}</span>;
}

/** A tool call's whole arguments, formatted by tool semantics (diff for edit, full file for write, command for bash, structured view for JSON tools). */
export function ToolArgs({ args, name, rawJson = false, wrap = true }: { args: ToolArgsPreview; name?: string; rawJson?: boolean; wrap?: boolean }) {
	const cut = args.omitted;
	const preClass = wrap ? undefined : "nowrap";

	if (name === "edit") {
		return (
			<div className="tool-args-formatted">
				{args.path && (
					<div className="tool-file-bar">
						<code>{args.path}</code>
						{(args.edits?.length ?? cut?.edits) !== undefined && (
							<span>{args.edits?.length ?? cut?.edits} {(args.edits?.length ?? cut?.edits) === 1 ? "edit" : "edits"}</span>
						)}
					</div>
				)}
				{args.edits && args.edits.length > 0 && <Diff patch={editPatch(args.edits)} />}
				{!args.edits && cut?.edits && <div className="hint" style={{ padding: "6px 12px" }}>{cut.edits} edit(s) omitted in preview</div>}
				{args.text && <pre className={preClass}>{args.text}</pre>}
			</div>
		);
	}

	if (name === "write") {
		return (
			<div className="tool-args-formatted">
				{args.path && <div className="tool-file-bar"><code>{args.path}</code>{args.content !== undefined && <span>{lineCount(args.content)} lines</span>}</div>}
				{args.content !== undefined && <pre className={preClass}>{args.content}</pre>}
				{args.content === undefined && cut?.content && <div className="hint" style={{ padding: "6px 12px" }}>File content omitted in preview</div>}
				{args.text && <pre className={preClass}>{args.text}</pre>}
			</div>
		);
	}

	if (name === "bash") {
		const cmdText = [args.command, cut?.command && "…command shortened"].filter((x): x is string => typeof x === "string").join("\n");
		return (
			<div className="tool-args-formatted">
				{cmdText !== "" && <pre className={`tool-cmd${wrap ? "" : " nowrap"}`}>{cmdText}</pre>}
				{args.text && <pre className={preClass}>{args.text}</pre>}
			</div>
		);
	}

	if (name === "read") {
		const parsed = tryParseJson(args.text);
		const extra = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : undefined;
		const restEntries = extra ? Object.entries(extra).filter(([k]) => !(args.path && (k === "offset" || k === "limit"))) : [];
		return (
			<div className="tool-args-formatted">
				{args.path && (
					<div className="tool-file-bar">
						<code>{args.path}</code>
						{extra?.offset !== undefined && <span>offset {String(extra.offset)}</span>}
						{extra?.limit !== undefined && <span>limit {String(extra.limit)}</span>}
					</div>
				)}
				{args.paths && args.paths.length > 0 && (
					<pre className={preClass}>{[...args.paths, cut?.paths ? `+${cut.paths} more paths` : undefined].filter(Boolean).join("\n")}</pre>
				)}
				{restEntries.length > 0 ? (
					rawJson ? <pre className={preClass}>{JSON.stringify(Object.fromEntries(restEntries), null, 2)}</pre> : <StructuredValue value={Object.fromEntries(restEntries)} />
				) : (
					args.text && !extra && <pre className={preClass}>{args.text}</pre>
				)}
			</div>
		);
	}

	const targets = [
		args.command,
		cut?.command && "…command shortened",
		args.path,
		...(args.paths ?? []),
		cut?.paths && `+${cut.paths} more paths`,
	].filter((x): x is string => typeof x === "string");
	const change = args.edits || args.content !== undefined ? JSON.stringify({ edits: args.edits, content: args.content }, null, 2) : undefined;
	const parsed = !rawJson ? tryParseJson(args.text) : undefined;

	return (
		<div className="tool-args-formatted">
			{targets.length > 0 && <pre className={preClass}>{targets.join("\n")}</pre>}
			{change !== undefined && <pre className={preClass}>{change}</pre>}
			{parsed !== undefined ? <StructuredValue value={parsed} /> : args.text !== undefined && <pre className={preClass}>{args.text}</pre>}
		</div>
	);
}

function rawArgsCopyText(args: ToolArgsPreview, name: string): string {
	if (name === "bash" && args.command) return args.command;
	if (name === "write" && args.content !== undefined) return args.content;
	if (name === "edit" && args.edits) return editPatch(args.edits);
	if (args.text) return args.text;
	return [args.command, args.path, ...(args.paths ?? [])].filter(Boolean).join("\n") || args.summary;
}

function argsMeta(name: string, args: ToolArgsPreview | null, clippedPending: boolean, failed: boolean): string {
	if (!args) return "source entry";
	const parts: string[] = [];
	if (name === "edit") {
		const n = args.edits?.length ?? args.omitted?.edits;
		if (n) parts.push(`${n} ${n === 1 ? "edit" : "edits"}`);
	} else if (name === "write") {
		if (args.content !== undefined) parts.push(`${lineCount(args.content)} lines`);
	} else if (name === "bash") {
		if (args.command && !clippedPending) {
			const n = lineCount(args.command);
			parts.push(n > 1 ? `${n} lines` : "command");
		}
	} else if (name === "read") {
		if (args.path) parts.push(args.path.split("/").at(-1) ?? args.path);
	}
	if (clippedPending) parts.push(failed ? "preview only" : "loads full");
	return parts.join(" · ");
}

function outputMeta(
	result: ToolResult | undefined,
	live: LiveSlot | undefined,
	waiting: boolean,
	resolved: { text: string; truncated: boolean; isFull: boolean },
): { section: string; pill: string } {
	if (waiting) return { section: "waiting…", pill: "" };
	if (resolved.isFull) {
		const shownKb = formatBytes(resolved.text.length);
		const lines = lineCount(resolved.text);
		if (resolved.truncated) {
			const sourceKb = result?.clippedBytes ? formatBytes(result.clippedBytes) : "";
			return {
				section: sourceKb ? `${shownKb} of ${sourceKb} · truncated` : `${shownKb} · truncated`,
				pill: sourceKb ? `${shownKb}/${sourceKb}` : `${shownKb}…`,
			};
		}
		return {
			section: lines > 1 ? `${lines} lines · ${shownKb}` : shownKb,
			pill: shownKb,
		};
	}
	if (result?.clipped && result.clippedBytes) {
		const kb = formatBytes(result.clippedBytes);
		return { section: kb, pill: kb };
	}
	const text = result?.text ?? live?.output ?? "";
	if (!text) return { section: "", pill: "" };
	const lines = lineCount(text);
	const compact = lines > 1 ? `${lines} lines` : `${text.length} chars`;
	return { section: compact, pill: compact };
}

export const ToolCall = memo(function ToolCall({
	name,
	args,
	argsClipped = false,
	host,
	threadId,
	entryId,
	callId,
	result,
	live,
	source,
	outputSource,
	callOpen = false,
	active = false,
	startedAt,
	now,
	reveal,
	defaultOpen = false,
}: {
	name: string;
	/** Null when the source entry alone has the arguments (or an orphan tool-result has none). */
	args: ToolArgsPreview | null;
	argsClipped?: boolean;
	host?: string;
	threadId?: string;
	entryId?: string;
	callId?: string;
	/** Optional override rendered before the sections. */
	source?: ReactNode;
	/** Optional override rendered after the sections. */
	outputSource?: ReactNode;
	result?: ToolResult;
	live?: LiveSlot;
	/** Evidence for toolCallState: the call is still open in the transcript, and the Session runs a turn. */
	callOpen?: boolean;
	active?: boolean;
	/** Start timestamp (ms) of the currently running call, for the live elapsed readout. */
	startedAt?: number;
	/** Optional fixed clock (ms) for deterministic rendering in tests. */
	now?: number;
	/** A reveal request for this call's result (ThreadView): each new request opens the body and output expando. */
	reveal?: number;
	/** True when this call is the sole item inside an opened Chat-mode run: open directly with its primary section to avoid double expansion. */
	defaultOpen?: boolean;
}) {
	const state = toolCallState({ result, open: callOpen, active });
	const running = state === "running";
	const isEdit = name === "edit" || name === "write";
	const [open, setOpen] = useRevealOpen(reveal);

	// Auto-expand running calls, unclipped errors, unclipped edits, or a sole call inside an opened Chat-mode run.
	const autoExpanded = defaultOpen || running || (result?.isError === true && !result.clipped) || (name === "edit" && !argsClipped);
	const expanded = open ?? autoExpanded;

	const outputPreview = result?.text ?? live?.output ?? "";
	const waiting = running && outputPreview === "";
	const hasOutput = outputPreview !== "" || waiting || Boolean(result?.clipped);
	const hasArgs = Boolean(args || argsClipped);

	const primaryIsArgs = isEdit || !hasOutput || waiting;

	const [argsOpen, setArgsOpen] = useState<boolean>(() => {
		if (defaultOpen) return primaryIsArgs;
		if (running && waiting) return true;
		if (name === "edit" && !argsClipped) return true;
		if (name === "write" && running && !argsClipped) return true;
		return false;
	});
	const [outputOpen, setOutputOpen] = useState<boolean>(() => {
		if (reveal) return true;
		if (defaultOpen) return isEdit ? Boolean(result?.isError) : hasOutput;
		if (running) return true;
		if (result?.isError && !result.clipped) return true;
		return false;
	});

	// Gate full-entry fetches on explicit reader action (clicking tool/section, direct pills, single-item run click,
	// ?e= reveal, or the single running tail call) so Session switches in Full mode never trigger a thundering herd.
	const [argsFetchAllowed, setArgsFetchAllowed] = useState(() => (defaultOpen && primaryIsArgs) || (running && waiting));
	const [outputFetchAllowed, setOutputFetchAllowed] = useState(() => Boolean(reveal) || (defaultOpen && (!isEdit ? hasOutput : Boolean(result?.isError))));

	useEffect(() => {
		if (reveal) {
			setOutputOpen(true);
			setOutputFetchAllowed(true);
		}
	}, [reveal]);

	// Transitioning into running (e.g. live pane comes online) ensures waiting output is visible.
	useEffect(() => {
		if (running) {
			setOutputOpen(true);
			if (waiting) {
				setArgsOpen(true);
				setArgsFetchAllowed(true);
			}
		}
	}, [running, waiting]);

	const [argsRawJson, setArgsRawJson] = useState(false);
	const [argsWrap, setArgsWrap] = useState(true);
	const [argsFullHeight, setArgsFullHeight] = useState(false);
	const [outRawJson, setOutRawJson] = useState(false);
	const [outWrap, setOutWrap] = useState(true);
	const [outFullHeight, setOutFullHeight] = useState(false);

	const {
		entry: fullArgsEntry,
		loading: argsLoading,
		error: argsError,
		retry: retryArgs,
	} = useFullEntry(host, threadId, entryId, Boolean(expanded && argsOpen && argsClipped && argsFetchAllowed));

	const {
		entry: fullOutputEntry,
		loading: outputLoading,
		error: outputError,
		retry: retryOutput,
	} = useFullEntry(host, threadId, result?.entry, Boolean(expanded && outputOpen && result?.clipped && outputFetchAllowed));

	const resolvedArgs = useMemo(() => {
		if (fullArgsEntry?.kind === "assistant") {
			const block = fullArgsEntry.blocks.find((b) => b.type === "tool" && (callId ? b.callId === callId : b.name === name));
			if (block && block.type === "tool") return block.args;
		}
		return args;
	}, [fullArgsEntry, args, callId, name]);

	const resolvedOutput = useMemo(() => {
		if (fullOutputEntry?.kind === "tool-result") {
			return { text: fullOutputEntry.text, truncated: fullOutputEntry.truncated, isFull: true };
		}
		return { text: outputPreview, truncated: Boolean(result?.truncated), isFull: !result?.clipped };
	}, [fullOutputEntry, outputPreview, result?.truncated, result?.clipped]);

	const parsedOutputJson = useMemo(() => {
		if (!outputOpen || !resolvedOutput.isFull) return undefined;
		return tryParseJson(resolvedOutput.text);
	}, [outputOpen, resolvedOutput.isFull, resolvedOutput.text]);

	const displayOutputText = useMemo(() => {
		if (parsedOutputJson !== undefined && !outRawJson) return JSON.stringify(parsedOutputJson, null, 2);
		return resolvedOutput.text;
	}, [parsedOutputJson, outRawJson, resolvedOutput.text]);

	const isStructuredArgs = useMemo(() => {
		if (!resolvedArgs || name === "edit" || name === "write" || name === "bash") return false;
		const parsed = tryParseJson(resolvedArgs.text);
		if (name === "read") {
			if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return false;
			return Object.keys(parsed as Record<string, unknown>).some((k) => !(resolvedArgs.path && (k === "offset" || k === "limit")));
		}
		return parsed !== undefined;
	}, [resolvedArgs, name]);

	const toggleHead = () => {
		const next = !expanded;
		setOpen(next);
		if (next) {
			if (isEdit) {
				setArgsOpen(true);
				setArgsFetchAllowed(true);
				setOutputOpen(Boolean(result?.isError));
				if (result?.isError) setOutputFetchAllowed(true);
			} else if (hasOutput) {
				setOutputOpen(true);
				setOutputFetchAllowed(true);
				setArgsOpen(waiting);
			} else if (hasArgs) {
				setArgsOpen(true);
				setArgsFetchAllowed(true);
			}
		}
	};

	const directOpenSection = (section: "args" | "output") => {
		if (section === "args") {
			const nextArgs = expanded ? !argsOpen : true;
			const nextOut = expanded ? outputOpen : false;
			setArgsOpen(nextArgs);
			if (!expanded) setOutputOpen(false);
			if (nextArgs) setArgsFetchAllowed(true);
			setOpen(nextArgs || nextOut);
		} else {
			const nextOut = expanded ? !outputOpen : true;
			const nextArgs = expanded ? argsOpen : false;
			setOutputOpen(nextOut);
			if (!expanded) setArgsOpen(false);
			if (nextOut) setOutputFetchAllowed(true);
			setOpen(nextArgs || nextOut);
		}
	};

	const toggleArgsSection = () => {
		const next = !argsOpen;
		setArgsOpen(next);
		if (next) setArgsFetchAllowed(true);
	};

	const toggleOutputSection = () => {
		const next = !outputOpen;
		setOutputOpen(next);
		if (next) setOutputFetchAllowed(true);
	};

	const argsHint = argsMeta(name, resolvedArgs, Boolean(argsClipped && !fullArgsEntry), Boolean(argsError));
	const outMeta = outputMeta(result, live, waiting, resolvedOutput);
	const shownKb = formatBytes(resolvedOutput.text.length);
	const sourceKb = result?.clippedBytes ? formatBytes(result.clippedBytes) : "";

	return (
		<div className="tool" data-result-entry={result?.entry}>
			<div className="tool-row">
				<button
					type="button"
					className={`tool-head disclosure${running ? " busy" : ""}`}
					onClick={toggleHead}
					aria-expanded={expanded}
				>
					{running && <span className="spinner" />}
					<span className="name">{name}</span>
					<span className="arg">{args ? args.summary : "Output only"}</span>
					<span className={`state ${result?.isError ? "err" : result ? "ok" : ""}`}>
						{state}
						{running && typeof startedAt === "number" && Number.isFinite(startedAt) && <>{" "}<ToolElapsed startedAt={startedAt} now={now} /></>}
					</span>
				</button>
				{(hasArgs || hasOutput) && (
					<span className="tool-direct-pills">
						{hasArgs && (
							<button
								type="button"
								className={`tool-pill${expanded && argsOpen ? " on" : ""}`}
								aria-pressed={expanded && argsOpen}
								onClick={() => directOpenSection("args")}
								title="Expand or collapse Arguments directly"
							>
								Args
							</button>
						)}
						{hasOutput && (
							<button
								type="button"
								className={`tool-pill${result?.isError ? " err" : ""}${expanded && outputOpen ? " on" : ""}`}
								aria-pressed={expanded && outputOpen}
								onClick={() => directOpenSection("output")}
								title="Expand or collapse Output directly"
							>
								{result?.isError ? "Err" : "Out"}{outMeta.pill ? ` · ${outMeta.pill}` : ""}
							</button>
						)}
					</span>
				)}
			</div>
			{expanded && (
				<div className="tool-body quiet-scroll">
					{source}
					{hasArgs && (
						<details
							className="tool-section"
							data-tool-section="args"
							open={argsOpen}
							onToggle={(e) => {
								const isOpen = e.currentTarget.open;
								if (isOpen !== argsOpen) {
									setArgsOpen(isOpen);
									if (isOpen) setArgsFetchAllowed(true);
								}
							}}
						>
							<summary
								className="disclosure tool-section-head"
								onClick={(e) => {
									e.preventDefault();
									toggleArgsSection();
								}}
							>
								<span className="tool-section-title">Arguments</span>
								{argsHint && <span className="tool-section-meta">{argsHint}</span>}
							</summary>
							{argsOpen && (
								<div className={`tool-section-body quiet-scroll${argsFullHeight ? " full-height" : ""}`}>
									{resolvedArgs && (
										<div className="tool-section-toolbar">
											{isStructuredArgs && (
												<button type="button" className="tool-mini-btn" onClick={() => setArgsRawJson((v) => !v)}>
													{argsRawJson ? "Structured" : "Raw JSON"}
												</button>
											)}
											<button type="button" className="tool-mini-btn" onClick={() => setArgsWrap((v) => !v)}>
												{argsWrap ? "No wrap" : "Wrap"}
											</button>
											<button type="button" className="tool-mini-btn" onClick={() => setArgsFullHeight((v) => !v)}>
												{argsFullHeight ? "Bound height" : "Full height"}
											</button>
											<CopyBtn text={rawArgsCopyText(resolvedArgs, name)} />
										</div>
									)}
									{argsLoading && (
										<div className="entry-inline-status" role="status">
											<span className="spinner" /> Loading full arguments…
										</div>
									)}
									{argsError && (
										<div className="entry-inline-error" role="alert">
											<span>Could not load full arguments: {argsError}</span>
											<button type="button" className="btn ghost small" onClick={retryArgs}>Retry</button>
										</div>
									)}
									{resolvedArgs && <ToolArgs args={resolvedArgs} name={name} rawJson={argsRawJson} wrap={argsWrap} />}
								</div>
							)}
						</details>
					)}

					{hasOutput && (
						<details
							className={`tool-section${result?.isError ? " is-error" : ""}`}
							data-tool-section="output"
							open={outputOpen}
							onToggle={(e) => {
								const isOpen = e.currentTarget.open;
								if (isOpen !== outputOpen) {
									setOutputOpen(isOpen);
									if (isOpen) setOutputFetchAllowed(true);
								}
							}}
						>
							<summary
								className="disclosure tool-section-head"
								onClick={(e) => {
									e.preventDefault();
									toggleOutputSection();
								}}
							>
								<span className="tool-section-title">{result?.isError ? "Error output" : "Output"}</span>
								{outMeta.section && <span className="tool-section-meta">{outMeta.section}</span>}
							</summary>
							{outputOpen && (
								<div className={`tool-section-body quiet-scroll${outFullHeight ? " full-height" : ""}`}>
									{!waiting && (
										<div className="tool-section-toolbar">
											{parsedOutputJson !== undefined && (
												<button type="button" className="tool-mini-btn" onClick={() => setOutRawJson((v) => !v)}>
													{outRawJson ? "Pretty JSON" : "Raw"}
												</button>
											)}
											<button type="button" className="tool-mini-btn" onClick={() => setOutWrap((v) => !v)}>
												{outWrap ? "No wrap" : "Wrap"}
											</button>
											<button type="button" className="tool-mini-btn" onClick={() => setOutFullHeight((v) => !v)}>
												{outFullHeight ? "Bound height" : "Full height"}
											</button>
											<CopyBtn text={resolvedOutput.text} />
										</div>
									)}
									{resolvedOutput.isFull && resolvedOutput.truncated && (
										<div className="tool-truncation-note" role="note">
											Showing first {shownKb}{sourceKb ? ` of ${sourceKb}` : ""} source output — full output remains in the Session file.
										</div>
									)}
									{outputLoading && (
										<div className="entry-inline-status" role="status">
											<span className="spinner" /> Loading full output{sourceKb ? ` (${sourceKb})` : ""}…
										</div>
									)}
									{outputError && (
										<div className="entry-inline-error" role="alert">
											<span>Could not load full output: {outputError}</span>
											<button type="button" className="btn ghost small" onClick={retryOutput}>Retry</button>
										</div>
									)}
									{waiting ? (
										<div className="hint" style={{ padding: "6px 12px 8px" }}>waiting for output</div>
									) : (
										displayOutputText !== "" && <pre className={outWrap ? undefined : "nowrap"}>{displayOutputText}</pre>
									)}
								</div>
							)}
						</details>
					)}
					{outputSource}
				</div>
			)}
		</div>
	);
});
