// The garden on the page: what waits for the person, then every part in its lasting place, as an outline or beside its
// graph. Three ways to answer: tick or pick, note a part or words in it, edit a passage. Notes gather and go as one.
import { Button, TextArea } from "@earendil-works/elanor-react";
import { type Access, ErrorLine, HistoryIcon, type ThingViewProps, useAction } from "@earendil-works/pi-roam/v1/web";
import { useEffect, useMemo, useRef, useState } from "react";
import type { GardenKind, GardenState, NoteRow } from "../contract.ts";
import { type Ask, type Garden, placed, type Placed } from "../core/model.ts";
import { Graph } from "./graph.tsx";
import { History } from "./history.tsx";
import { dayBack, dayWords, type Doing, isDay, type Way, Outline } from "./outline.tsx";
import { useSeen } from "./seen.ts";
import { SelectionNote } from "./selection.tsx";
import { Waiting } from "./waiting.tsx";
import css from "./garden.module.css";

export const GARDEN_READ = ["now"] as const;
type Write = Access<typeof GardenKind.contract, "write">;
type Read = Access<typeof GardenKind.contract, "read">;

export function GardenScreen({ workspace, thing, held }: ThingViewProps<typeof GardenKind, typeof GARDEN_READ>) {
	const state = held.data.now as unknown as GardenState;
	return <Page key={thing} garden={thing} read={held.can.read} session={workspace} state={state} write={held.can.write} />;
}

/** A garden nobody tends: read, fold and turn it to its graph, nothing else. */
export function StillGarden({ garden }: { garden: Garden }) {
	const state = useMemo((): GardenState => ({ n: 1, garden, log: [], notes: [], editing: null, kept: [], told: 1, path: "", folder: "" }), [garden]);
	return <Page garden="example" read={undefined} session="" state={state} write={undefined} />;
}

function Page({ garden: id, session, state, read, write }: { garden: string; session: string; state: GardenState; read: Read | undefined; write: Write | undefined }) {
	const action = useAction(write);
	const reading = useAction(read);
	const [way, setWay] = useState<Way>("outline");
	const [history, setHistory] = useState<string | null | undefined>(undefined);
	const [old, setOld] = useState<{ n: number; garden: Garden }>();
	const [doing, setDoing] = useState<Doing>();
	const root = useRef<HTMLDivElement>(null);
	const { fresh, seen } = useSeen(id, state);
	const garden = old?.garden ?? state.garden;
	const rows = useMemo(() => placed(garden), [garden]);
	const asks = rows.filter((row): row is Placed & { part: Ask } => row.part.kind === "ask" && row.part.answer === null);
	const today = dayBack(0);
	const due = rows.filter(({ part }) => (part.kind !== "node" || part.state !== "done") && !asks.some((row) => row.part === part) && part.waits.some((one) => isDay(one) && one <= today));
	const live = old === undefined && write !== undefined ? write : undefined;

	const run = async (call: (write: Write, ctx: Parameters<Parameters<typeof action.run>[0]>[0]) => Promise<unknown>) =>
		live === undefined ? false : (await action.overlap((ctx) => call(live, ctx))).kind === "done";
	const writing = useRef(new Set<() => Promise<boolean>>()).current;
	const act = {
		writing,
		touch: (touch: Parameters<Write["touch"]>[0]["touch"]) => run((write, ctx) => write.touch({ touch }, ctx)),
		note: (part: string | null, quote: string, text: string) => run((write, ctx) => write.note({ part, quote, text }, ctx)),
		drop: (note: string) => run((write, ctx) => write.dropNote({ id: note }, ctx)),
		edit: (part: string | null) => run((write, ctx) => write.edit({ part }, ctx)),
	};
	const show = async (n: number | undefined) => {
		if (n === undefined || n === state.n || read === undefined) return setOld(undefined);
		const answer = await reading.overlap((ctx) => read.version({ n }, ctx));
		if (answer.kind === "done") setOld({ n, garden: (answer.value as { garden: Garden }).garden });
	};
	const [open, setOpen] = useState<ReadonlyMap<string, boolean>>(new Map());
	const openAll = (parts: readonly string[], shown: boolean) => setOpen((now) => new Map([...now, ...parts.map((part) => [part, shown] as const)]));
	const goTo = (part: string) => {
		const chain: string[] = [];
		for (let at = rows.find((row) => row.part.id === part); at !== undefined; at = rows.find((row) => row.part.id === at!.parent)) chain.push(at.part.id);
		openAll(chain, true);
		// Drawn first, then shown.
		setTimeout(() => reveal(part), 0);
	};
	const reveal = (part: string) => {
		const at = root.current?.querySelector(`[data-part="${part}"]`);
		at?.scrollIntoView({ block: "center", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
		at?.classList.remove(css.found!);
		requestAnimationFrame(() => at?.classList.add(css.found!));
	};
	useGoing(goTo);

	const last = state.log[0];
	const shared = { open, setOpen: openAll, asks: asks.length, rows, garden, notes: old === undefined ? state.notes : [], fresh: old === undefined ? fresh : new Set<string>(), act: live === undefined ? undefined : act, doing, setDoing, goTo, onHistory: (part: string) => setHistory(part), editing: state.editing?.part ?? null };
	return (
		<div className={css.page} data-garden={state.n} ref={root}>
			<header className={css.head}>
				<div className={css.titleRow}>
					<h1 className={css.title}>{garden.title}</h1>
					<div className={css.ways} role="group" aria-label="View">
						{(["outline", "graph"] as const).map((one) => (
							<button aria-pressed={way === one} className={css.way} key={one} onClick={() => setWay(one)} type="button">
								{one === "outline" ? "Outline" : "Graph"}
							</button>
						))}
					</div>
				</div>
				{garden.now === null ? null : <p className={css.now}>{garden.now}</p>}
				<div className={css.meta}>
					{last === undefined ? null : (
						<button className={css.quiet} data-garden-history="" onClick={() => setHistory(history === undefined ? null : undefined)} type="button">
							<HistoryIcon /> Changed <When at={last.at} /> · #{state.n}
						</button>
					)}
					{way === "graph" ? null : (
						<button className={css.quiet} data-garden-open="" onClick={() => { const parts = rows.map((row) => row.part.id); openAll(parts, !parts.every((part) => open.get(part))); }} type="button">
							{rows.every((row) => open.get(row.part.id)) ? "Close all" : "Open all"}
						</button>
					)}
					{fresh.size === 0 || old !== undefined ? null : (
						<button className={css.freshNote} onClick={seen} type="button">
							{fresh.size} new since you looked · Mark read
						</button>
					)}
				</div>
			</header>
			{old === undefined ? null : (
				<div className={css.oldBar} role="status">
					<span>As it was at #{old.n}</span>
					<Button density="compact" hierarchy="secondary" onClick={() => setOld(undefined)}>Back to now</Button>
				</div>
			)}
			{history === undefined ? null : <History onClose={() => setHistory(undefined)} onPart={goTo} onVersion={(n) => void show(n)} part={history} rows={rows} session={session} shown={old?.n ?? state.n} state={state} />}
			<Waiting>
				{[
					...asks.toSorted((a, b) => (a.part.by ?? "9999").localeCompare(b.part.by ?? "9999")).map((row) => ({ ...row, said: row.part.by === null ? "" : `by ${dayWords(row.part.by)}` })),
					...due.map((row) => ({ ...row, said: "its day has come" })),
				].map(({ part, number, said }) => (
					<button className={css.askLink} key={part.id} onClick={() => goTo(part.id)} type="button">
						<span className={css.number}>{number}</span> {part.title}
						{said === "" ? null : <span className={css.by}>{said}</span>}
					</button>
				))}
			</Waiting>
			{way === "outline" ? <Outline {...shared} /> : <Graph {...shared} />}
			{live === undefined ? null : (
				<>
					<SelectionNote act={act} root={root} />
					<Basket act={act} pending={action.pending} send={async (requestId) => {
						// A note still being written goes along.
						for (const save of [...writing]) if (!(await save())) return false;
						return run((write, ctx) => write.send({ requestId }, ctx));
					}} state={state} titles={new Map(rows.map((row) => [row.part.id, `${row.number} ${row.part.title}`]))} />
				</>
			)}
			<ErrorLine text={action.error ?? reading.error} />
		</div>
	);
}

/** What the person has written or changed and the gardener has not heard: it goes in one message, when they say. */
function Basket({ state, act, send, pending, titles }: { state: GardenState; act: { note(part: null, quote: string, text: string): Promise<boolean>; drop(note: string): Promise<boolean> }; send(requestId: string): Promise<boolean>; pending: boolean; titles: ReadonlyMap<string, string> }) {
	const drafts = state.notes.filter((note) => note.state === "draft");
	const changes = state.log.filter((one) => one.by === "person" && one.n > state.told).length;
	const [open, setOpen] = useState(false);
	const [text, setText] = useState("");
	const said = [drafts.length > 0 ? `${drafts.length} ${drafts.length === 1 ? "note" : "notes"}` : "", changes > 0 ? `${changes} ${changes === 1 ? "change" : "changes"} of yours` : ""].filter(Boolean).join(", ");
	const go = async () => {
		if (text.trim() !== "" && !(await act.note(null, "", text.trim()))) return;
		setText("");
		if (await send(crypto.randomUUID())) setOpen(false);
	};
	return (
		<div className={css.basket} data-garden-basket="">
			{open ? (
				<div className={css.basketBody}>
					{drafts.map((note) => (
						<Draft drop={() => void act.drop(note.id)} key={note.id} note={note} title={note.part === null ? "" : (titles.get(note.part) ?? note.part)} />
					))}
					<TextArea aria-label="A note on the whole garden" onChange={(event) => setText(event.currentTarget.value)} placeholder="Anything about the whole garden" rows={2} value={text} />
				</div>
			) : null}
			<div className={css.basketRow}>
				<button aria-expanded={open} className={css.quiet} onClick={() => setOpen(!open)} type="button">
					{said === "" ? "Tell the gardener…" : said}
				</button>
				{said === "" && text.trim() === "" ? null : (
					<Button data-garden-send="" density="compact" hierarchy="primary" onClick={() => void go()} pending={pending}>Send together</Button>
				)}
			</div>
		</div>
	);
}

function Draft({ note, title, drop }: { note: NoteRow; title: string; drop(): void }) {
	return (
		<div className={css.draft}>
			<div className={css.draftBody}>
				{title === "" ? null : <span className={css.draftPart}>{title}</span>}
				{note.quote === "" ? null : <span className={css.quote}>{note.quote}</span>}
				<span>{note.text}</span>
			</div>
			<button className={css.quiet} onClick={drop} type="button">Remove</button>
		</div>
	);
}

/** A time that keeps counting, its date behind it. */
export function When({ at }: { readonly at: number }) {
	const [now, tick] = useState(Date.now);
	useEffect(() => {
		const timer = setInterval(() => tick(Date.now()), 30_000);
		return () => clearInterval(timer);
	}, []);
	const minutes = Math.max(0, Math.round((now - at) / 60_000));
	const said = minutes < 1 ? "just now" : minutes < 60 ? `${minutes} min ago` : minutes < 24 * 60 ? `${Math.round(minutes / 60)} h ago` : `${Math.round(minutes / 1440)} d ago`;
	return <time dateTime={new Date(at).toISOString()} title={new Date(at).toLocaleString()}>{said}</time>;
}

/** The transcript's lines point at a part: the open page goes there. */
const going = new Set<(part: string) => void>();
let wanted: string | undefined;
export function goToPart(part: string): void {
	wanted = part;
	for (const go of going) go(part);
}
function useGoing(go: (part: string) => void): void {
	const latest = useRef(go);
	latest.current = go;
	useEffect(() => {
		const heard = (part: string) => {
			wanted = undefined;
			// The pane may be coming to the front in this moment.
			setTimeout(() => latest.current(part), 50);
		};
		going.add(heard);
		if (wanted !== undefined) heard(wanted);
		return () => void going.delete(heard);
	}, []);
}
