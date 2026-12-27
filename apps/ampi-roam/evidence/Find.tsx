// This state lives only in the expanded control for the selected conversation.
import { withAbortSignal } from "@earendil-works/pi-roam/v1";
import { useAction, useHeld } from "@earendil-works/pi-roam/v1/web";
import { FindHistory, type FindQuery } from "./find-contract.ts";
import { useLayoutEffect, useRef, useState } from "react";
import { limits, type Position, type Stop } from "./scan.ts";
import type { EvidenceSource, EvidenceTarget } from "./projection.ts";
import css from "./panel.module.css";

type Props = EvidenceTarget & {
	latest: EvidenceSource["entry"] | undefined;
	onSource: ((source: EvidenceSource) => void) | undefined;
};
const words: Record<Stop, string> = {
	start: "Reached the beginning.",
	pages: "Page limit reached.",
	bytes: "Size limit reached.",
	hits: "Result limit reached.",
	cancelled: "Stopped. Interrupted pass discarded.",
	failed: "Search failed. Interrupted pass discarded.",
};

// The draft is local even before the conversation's first grant. Acquire a hold on submit only;
// a warm grant (the session's main conversation) lets that first submit call the worker at once.
export function Find({ session, conversation, latest, onSource }: Props) {
	const [submitted, submit] = useState(false);
	const hold = useHeld(FindHistory, submitted ? { session, conversation } : undefined, []);
	const held = hold.kind === "ready" ? hold.held : undefined;
	const read = held?.can.read;
	const { overlap } = useAction(held);
	const [query, edit] = useState("");
	const [reply, show] = useState<{ grant: object; position: Position }>();
	const position = read && reply?.grant === read ? reply.position : undefined;
	const [stop, setStop] = useState<Stop>();
	const [pass, start] = useState<{ input: FindQuery; initial: Position }>();
	const busy = !!pass;
	const grant = useRef<object | undefined>(undefined);
	useLayoutEffect(() => {
		const previous = grant.current;
		grant.current = read;
		if ((previous && previous !== read) || (submitted && hold.kind !== "loading" && !read)) {
			show(undefined);
			start(undefined);
			setStop(undefined);
			edit("");
			return;
		}
		if (!pass || !read) return;
		const task = new AbortController();
		void overlap((ctx) => read.find(pass.input, withAbortSignal(task.signal, ctx))).then((answer) => {
			if (task.signal.aborted) return;
			const result = answer.kind === "done" ? answer.value : undefined;
			start(undefined);
			if (!result || result.stop === "failed") {
				show((prev) => prev ?? { grant: read, position: pass.initial });
				setStop("failed");
				return;
			}
			show({
				grant: read,
				position: {
					through: pass.initial.through,
					scanned: pass.initial.scanned + result.scanned,
					hits: result.hits,
					...(result.before === undefined ? {} : { before: result.before }),
				},
			});
			setStop(result.stop);
		});
		return () => task.abort();
	}, [pass, read, overlap, submitted, hold.kind]);
	function cancel() {
		if (read && pass && !reply) show({ grant: read, position: pass.initial });
		start(undefined);
		setStop("cancelled");
	}
	function run(resume: boolean) {
		if (!query.trim() || !latest || pass) return;
		const initial: Position = resume && position ? position : { through: latest, scanned: 0, hits: [] };
		const { through, before } = initial;
		setStop(undefined);
		submit(true);
		start({ initial, input: { query: query.trim(), through, ...(before === undefined ? {} : { before }) } });
	}
	if (submitted && hold.kind !== "loading" && !read)
		return <small role="status">Find unavailable for this conversation.</small>;
	return (
		<section className={css.find} aria-label="Find across this conversation">
			<form
				className={css.bar}
				onSubmit={(event) => {
					event.preventDefault();
					void run(false);
				}}
				autoComplete="off"
			>
				<input
					aria-label="Find message text"
					placeholder="Find message text"
					type="search"
					maxLength={160}
					value={query}
					disabled={busy}
					onChange={(event) => {
						edit(event.target.value);
						show(undefined);
						setStop(undefined);
					}}
				/>
				{busy ? (
					<button
						type="button"
						onClick={(event) => {
							event.preventDefault();
							cancel();
						}}
					>
						Cancel
					</button>
				) : (
					<button type="submit" disabled={!latest || !query.trim()}>
						{position ? "Restart" : "Search"}
					</button>
				)}
				{stop && stop !== "start" && position && (
					<button type="button" onClick={() => void run(true)}>
						Find older
					</button>
				)}
			</form>
			{busy && !position ? <small role="status">Searching…</small> : !position ? (
				<small>
					Find across this conversation · input and assistant prose, including inherited history. Up to{" "}
					{limits.pages} pages per search; pauses after a page reaches the {limits.bytes / 1048576} MiB
					budget.
				</small>
			) : (
				<>
					<small role="status">
						{position.scanned.toLocaleString()} entries checked from #{position.through}
						{position.before && ` back to #${position.before}`} · {position.hits.length} matches shown.{" "}
						{stop ? words[stop] : "Searching…"}{" "}
						{position.through !== latest && "Restart to include newer entries."}
					</small>
					<div className={css.hits}>
						{position.hits.map(({ source, label, excerpt }) => {
							const content = (
								<>
									<small>
										{label} · {source.origin} / #{source.entry}
									</small>
									<br />
									{excerpt}
								</>
							);
							return onSource ? (
								<button type="button" key={source.entry} onClick={() => onSource(source)}>
									{content}
								</button>
							) : (
								<div key={source.entry}>{content}</div>
							);
						})}
					</div>
				</>
			)}
		</section>
	);
}
