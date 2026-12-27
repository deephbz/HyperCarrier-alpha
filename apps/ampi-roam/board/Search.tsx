// The board's find field: an instant title and project filter, and on Enter a search of every readable message.
import { QUERY_MAX, type RolePlaceRow, withAbortSignal } from "@earendil-works/pi-roam/v1";
import { CodingApp } from "@earendil-works/pi-roam/v1/coding";
import { type SearchHit, SessionSearch } from "@earendil-works/pi-roam/v1/search";
import {
	type Held,
	PageConnection,
	useAction,
	useHeld,
	useLinks,
	useMe,
	useRegistry,
} from "@earendil-works/pi-roam/v1/web";
import { TimeAgo } from "@earendil-works/pi-roam/v1/web/sessions";
import { useEffect, useMemo, useState } from "react";
import css from "./board.module.css";

const limit = 30;
const noRead = [] as const;
type SearchHandle = Held<typeof SessionSearch>;

function Results({ query, retry }: { query: string; retry: () => void }) {
	const links = useLinks();
	const hold = useHeld(SessionSearch, {}, noRead);
	const held = hold.kind === "ready" ? hold.held : undefined;
	const { overlap } = useAction(held);
	const [reply, setReply] = useState<{ held: SearchHandle; hits: readonly SearchHit[] | null }>();
	useEffect(() => {
		if (!held) return;
		const abort = new AbortController();
		const timer = window.setTimeout(() => {
			void overlap((ctx) => held.plain.search({ query, limit }, withAbortSignal(abort.signal, ctx))).then(
				(answer) => {
					if (!abort.signal.aborted) setReply({ held, hits: answer.kind === "done" ? answer.value : null });
				},
			);
		}, 145);
		return () => {
			window.clearTimeout(timer);
			abort.abort();
		};
	}, [held, overlap, query]);
	const hits = reply && reply.held === held ? reply.hits : undefined;
	if (hold.kind === "failed" || hold.kind === "unavailable" || hits === null)
		return (
			<p role="alert">
				Message search unavailable.{" "}
				<button type="button" onClick={retry}>
					Retry
				</button>
			</p>
		);
	if (!hits) return <p role="status">Searching messages…</p>;
	if (!hits.length) return <p role="status">No indexed messages match.</p>;
	return (
		<>
			<p role="status">
				{hits.length === limit
					? `First ${limit} matches`
					: `${hits.length} ${hits.length === 1 ? "match" : "matches"}`}
			</p>
			<div className={css.hits}>
				{hits.map(({ place, session, conversation, entry, snippet, role, messageAt }) => {
					const path = place.path
						.map((part) => part.name)
						.filter(Boolean)
						.join(" / ");
					return (
						<a
							key={JSON.stringify([session, conversation, entry])}
							data-ampi-hit=""
							href={links.href(
								{ kind: "workspace", workspace: session },
								{ kind: "app", app: CodingApp, piece: ["~c", conversation, "~entry", String(entry)] },
							)}
						>
							<span className={css.line}>
								<strong>{place.title || "Untitled session"}</strong>
								<TimeAgo at={messageAt} />
							</span>
							{path && <small>{path}</small>}
							<span>{snippet}</span>
							<small>
								{role === "assistant" ? "Assistant" : "User"} · Source {conversation} / #{entry} ↗
							</small>
						</a>
					);
				})}
			</div>
		</>
	);
}

/**
 * The board's one find field: typing filters Session titles and projects (the caller's `value`), Enter searches the
 * indexed messages of every session the person can read, whatever the project filter. Results show while the field
 * still holds the searched words.
 */
export function Find({ rows, value, onChange }: { rows: readonly RolePlaceRow[]; value: string; onChange: (text: string) => void }) {
	const me = useMe();
	// Hold the empty method handle alongside the directory. Never prefetch a query or any messages.
	useHeld(SessionSearch, me?.kind === "person" ? {} : undefined, noRead);
	const [searched, setSearched] = useState("");
	const [attempt, retry] = useState(0);
	const query = value.trim();
	const permissions = useMemo(() => JSON.stringify(rows.map((row) => [row.workspace, row.role])), [rows]);
	const connection = useRegistry(PageConnection);
	const offline = connection !== undefined && connection !== "connected";
	const shown = me?.kind === "person" && searched !== "" && searched === query;
	return (
		<div className={css.search}>
			<input
				type="search"
				maxLength={QUERY_MAX}
				autoComplete="off"
				enterKeyHint="search"
				aria-label="Find sessions or projects"
				placeholder="Filter · Enter searches messages"
				value={value}
				onChange={(event) => onChange(event.currentTarget.value)}
				onKeyDown={(event) => {
					if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
					event.preventDefault();
					setSearched(query);
					if (searched === query) retry((n) => n + 1);
				}}
			/>
			{shown && (offline ? (
				<p role="status">Reconnect to search messages.</p>
			) : (
				// A fresh subtree on query, role or retry changes, including A → B → A. Activity alone never reissues a query.
				<Results key={`${attempt}:${permissions}:${query}`} query={query} retry={() => retry((n) => n + 1)} />
			))}
		</div>
	);
}
