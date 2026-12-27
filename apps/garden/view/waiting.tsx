// What waits for the person, first on a garden and on the page over all of them: the nearest day first, a few at once.
import { type ReactNode, useState } from "react";
import css from "./garden.module.css";

const FIRST = 5;

export function Waiting({ children }: { children: readonly ReactNode[] }) {
	const [all, setAll] = useState(false);
	if (children.length === 0) return null;
	const more = children.length - FIRST;
	return (
		<nav aria-label="Waiting for you" className={css.asks} data-garden-waiting={children.length}>
			<span className={css.asksHead}>Waiting for you</span>
			{all || more <= 1 ? children : children.slice(0, FIRST)}
			{more <= 1 ? null : <button aria-expanded={all} className={css.quiet} onClick={() => setAll(!all)} type="button">{all ? "Fewer" : `${more} more`}</button>}
		</nav>
	);
}
