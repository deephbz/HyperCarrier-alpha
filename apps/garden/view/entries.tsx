// What a garden leaves in the conversation: a line where the gardener changed it, and a person's notes as their message.
import type { EntryRendererProps } from "@earendil-works/pi-roam/v1/web/transcript";
import type { SentData, TendedData } from "../contract.ts";
import css from "./garden.module.css";
import { goToPart } from "./garden-view.tsx";
import { useGardenHref } from "./link.ts";

const MOST = 4;

export function TendedLine({ entry, session }: EntryRendererProps<TendedData>) {
	const { garden, n, message, parts } = entry.data;
	const href = useGardenHref()(session, garden);
	return (
		<div className={css.tended} data-garden-tended={n}>
			<a href={href}>Garden #{n}: {message}</a>
			{parts.slice(0, MOST).map(({ id, number, title, touch }) =>
				touch === "removed" ? <span key={id}><s>{title}</s></span> : <a data-garden-goto={id} href={href} key={id} onClick={() => goToPart(id)}>{number} {title}</a>,
			)}
			{parts.length > MOST ? <span>+{parts.length - MOST}</span> : null}
		</div>
	);
}

export function SentNotes({ entry, session }: EntryRendererProps<SentData>) {
	const { garden, notes, changes } = entry.data;
	const href = useGardenHref()(session, garden);
	return (
		<div className={css.sent} data-garden-sent={notes.length}>
			<a className={css.commitMeta} href={href}>On the garden</a>
			{changes.map((change) => <span key={change}>{change}</span>)}
			{notes.map(({ part, quote, text }, i) => (
				<div className={css.draftBody} key={`${i}${part}`}>
					<span className={css.draftPart}>{part}</span>
					{quote === "" ? null : <span className={css.quote}>{quote}</span>}
					<span>{text}</span>
				</div>
			))}
		</div>
	);
}
