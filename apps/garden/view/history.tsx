// The garden's line of commits, whole or one part's: whose, what it said, the turn it came from, and the garden then.
import type { SessionId } from "@earendil-works/pi-roam/v1";
import { CodingApp } from "@earendil-works/pi-roam/v1/coding";
import { CloseIcon, useLinks } from "@earendil-works/pi-roam/v1/web";
import type { CommitRow, GardenState } from "../contract.ts";
import type { Placed } from "../core/model.ts";
import css from "./garden.module.css";
import { When } from "./garden-view.tsx";

type Props = { state: GardenState; session: string; part: string | null; rows: readonly Placed[]; shown: number; onVersion(n: number | undefined): void; onPart(part: string): void; onClose(): void };

export function History({ state, session, part, rows, shown, onVersion, onPart, onClose }: Props) {
	const links = useLinks();
	const names = new Map(rows.map((row) => [row.part.id, `${row.number} ${row.part.title}`]));
	const log = part === null ? state.log : state.log.filter((one) => one.changed.some(({ id }) => id === part));
	const turn = ({ turn: at }: CommitRow) => (at === null || at.session !== session ? undefined : links.href({ kind: "workspace", workspace: session as SessionId }, { kind: "app", app: CodingApp, piece: ["~c", at.conversation, "~entry", String(at.entry)] }));
	return (
		<section aria-label="History" className={css.history} data-garden-log={log.length}>
			<div className={css.historyHead}>
				<strong>{part === null ? "History" : `History of ${names.get(part) ?? part}`}</strong>
				<button aria-label="Close history" className={css.tool} onClick={onClose} type="button"><CloseIcon /></button>
			</div>
			<ol className={css.log}>
				{log.map((one) => {
					const href = turn(one);
					return (
						<li className={css.commit} data-shown={one.n === shown || undefined} key={one.n}>
							<span className={css.commitDot} data-by={one.by} />
							<div className={css.commitBody}>
								<button className={css.commitMessage} onClick={() => onVersion(one.n)} title="Show the garden as it was" type="button">{one.message}</button>
								<span className={css.commitMeta}>#{one.n} · {one.by === "person" ? one.who : "Gardener"} · <When at={one.at} />{href === undefined ? null : <> · <a data-garden-turn="" href={href}>The turn it came from</a></>}</span>
								{part !== null || one.changed.length === 0 ? null : (
									<span className={css.commitParts}>
										{one.changed.slice(0, 6).map(({ id, touch }) => (names.has(id) ? <button className={css.jump} data-touch={touch} key={id} onClick={() => onPart(id)} type="button">{names.get(id)}</button> : <span key={id}>{id} ({touch})</span>))}
										{one.changed.length > 6 ? <span>+{one.changed.length - 6}</span> : null}
									</span>
								)}
								{one.overrode.map(({ part: over, why }) => <span className={css.over} key={over}>Changed your words on {names.get(over) ?? over}: {why}</span>)}
							</div>
						</li>
					);
				})}
			</ol>
		</section>
	);
}
