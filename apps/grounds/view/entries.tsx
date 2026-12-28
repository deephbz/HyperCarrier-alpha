// The person's words where they arrived: a message of theirs in the session of the chief of staff or a Keeper.
import { useLinkHref, homePath, useMessages } from "@earendil-works/pi-roam/v1/web";
import type { EntryRendererProps } from "@earendil-works/pi-roam/v1/web/transcript";
import type { SentData } from "../contract.ts";
import { messages } from "../messages.ts";
import { GroundsApp } from "../plugin.ts";
import css from "./grounds.module.css";

export function SentWords({ entry }: EntryRendererProps<SentData>) {
	const { t } = useMessages(messages);
	const href = useLinkHref()(homePath([], GroundsApp));
	return (
		<div className={css.sent} data-grounds-sent={entry.data.lines.length}>
			<a href={href}>{t("onGrounds")}</a>
			{entry.data.lines.map(({ title, text, quote }, n) => (
				<div className={css.sentLine} key={`${n}${title}`}>
					<span className={css.sentTitle}>{title}</span>
					{quote ? <span className={css.sentQuote}>{quote}</span> : null}
					<span>{text}</span>
				</div>
			))}
		</div>
	);
}
