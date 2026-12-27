// Purpose: the Usage pane: this session's indexed spend beside its transcript.
// Scope: placement and the data-limit note only; overview/Spend.tsx owns the chart and its read.
import type { SidePartProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { SessionUsage } from "../overview/Spend.tsx";
import css from "./side.module.css";

export function UsageSide({ session }: SidePartProps<undefined>) {
	return (
		<section className={css.side} data-ampi-side="usage" aria-label="Usage">
			<SessionUsage session={session} />
			<p className={css.note}>
				Whole session, every conversation. Usage is indexed per hour and kept for 96 hours; nothing finer or older is
				shown.
			</p>
		</section>
	);
}
