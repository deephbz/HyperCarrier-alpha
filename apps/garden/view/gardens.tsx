// Every garden of this Pi on one page: what each is about now, what waits for a person, what changed last. The gardens
// say it themselves at each commit; nothing here is written by hand. With none yet, how to plant the first.
import { Button } from "@earendil-works/elanor-react";
import { homePath, useHeld, useLinkHref, useMe } from "@earendil-works/pi-roam/v1/web";
import { CodingApp } from "@earendil-works/pi-roam/v1/coding";
import { useState } from "react";
import { AllGardens } from "../all.ts";
import type { GardenCard } from "../contract.ts";
import type { Garden } from "../core/model.ts";
import EXAMPLE from "./example.json" with { type: "json" };
import css from "./garden.module.css";
import { goToPart, StillGarden, When } from "./garden-view.tsx";
import { useGardenHref } from "./link.ts";
import { dayWords } from "./outline.tsx";
import { Waiting } from "./waiting.tsx";

export const FIRST = `Start a garden for this session: one page that says what stands now, so that I need not scroll back. Read api("hc__garden__garden") in a script first. Give each topic, step, choice and open question of ours a part, short, with what waits for me first. Show it to me, and keep it current as we work.`;

const READ = ["all"] as const;

export function GardensApp() {
	const me = useMe();
	const owner = me?.kind === "person" && me.owner;
	const hold = useHeld(AllGardens, owner ? {} : undefined, READ);
	const cards = hold.kind === "ready" ? (hold.held.data.all as readonly GardenCard[]) : undefined;
	return (
		<div className={css.all} data-gardens={cards?.length}>
			<div className={css.allColumn}>
				<h1 className={css.title}>Gardens</h1>
				{me !== undefined && !owner ? <p>Only an owner of this Pi sees every garden. Each garden is open to whoever may read its session.</p> : null}
				{hold.kind === "failed" || hold.kind === "unavailable" ? <p role="alert">The gardens cannot be read now. Open this page again.</p> : null}
				{cards === undefined ? null : cards.length === 0 ? <Empty /> : <Cards cards={cards} />}
			</div>
		</div>
	);
}

function Cards({ cards }: { cards: readonly GardenCard[] }) {
	const href = useGardenHref();
	const hrefOf = (card: GardenCard) => href(card.session, card.garden);
	const waiting = cards.flatMap((card) => card.asks.map((ask) => ({ card, ask }))).sort((a, b) => (a.ask.by ?? "9999").localeCompare(b.ask.by ?? "9999"));
	return (
		<>
			{waiting.length === 0 ? <p className={css.cardMeta}>Nothing waits for you.</p> : (
				<Waiting>
					{waiting.map(({ card, ask }) => (
						<a className={css.askLink} data-gardens-ask="" href={hrefOf(card)} key={`${card.garden}/${ask.id}`} onClick={() => goToPart(ask.id)}>
							{ask.title}
							<span className={css.by}>{card.title}{ask.by === null ? "" : ` · by ${dayWords(ask.by)}`}</span>
						</a>
					))}
				</Waiting>
			)}
			{cards.map((card) => (
				<a className={css.card} data-gardens-card={card.garden} href={hrefOf(card)} key={card.garden}>
					<span className={css.cardHead}>
						{card.title}
						<span className={css.cardMeta}>{card.asks.length === 0 ? "" : `${card.asks.length} waiting · `}{card.done} of {card.parts} done</span>
					</span>
					{card.now === null ? null : <span>{card.now}</span>}
					<span className={css.cardMeta}><When at={card.at} />: {card.last}</span>
				</a>
			))}
		</>
	);
}

/** The first screen of a new install: what a garden is, and the words that start one. */
function Empty() {
	const link = useLinkHref();
	const [copied, setCopied] = useState(false);
	return (
		<div className={css.empty} data-gardens-empty="">
			<p>A conversation says what happened. A garden says <strong>what stands now</strong>: one page per session, kept current by the session's own agent. Every garden shows up here, with what waits for you on top.</p>
			<h2>Start the first one</h2>
			<ol>
				<li>Open a session in <a href={link(homePath([], CodingApp))}>Coding</a>, best one that has been going for a while. A new Pi asks you to sign in to a model first.</li>
				<li>Send its agent this:
					<blockquote className={css.quote}>{FIRST}</blockquote>
					<Button data-gardens-copy="" density="compact" hierarchy="secondary" onClick={() => void navigator.clipboard.writeText(FIRST).then(() => setCopied(true))}>{copied ? "Copied" : "Copy"}</Button>
				</li>
				<li>The garden opens beside the conversation. Press Note on any part, or select words in it, to say what should change. Your notes go to the agent together.</li>
			</ol>
			<h2>What it looks like</h2>
			<p className={css.cardMeta}>An invented example. Press a part to open it, or turn it to its graph.</p>
			<div className={css.sample} data-gardens-example="">
				<StillGarden garden={EXAMPLE as unknown as Garden} />
			</div>
		</div>
	);
}
