// The parts as an outline: a line each, its details below while open. Numbers and order come from the garden's code, so
// a part that grows pushes nothing else around.
import { imageLinks, Markdown } from "@earendil-works/elanor-markdown/react";
import { Button, TextArea } from "@earendil-works/elanor-react";
import { ChatBubbleIcon, EditIcon, HistoryIcon } from "@earendil-works/pi-roam/v1/web";
import { type ReactNode, useEffect, useRef, useState } from "react";
import type { NoteRow, Touch } from "../contract.ts";
import type { Static } from "@earendil-works/pi-roam/v1";
import { type Ask, type Block, type Choice, folded, type Garden, isPart, type Part, type Placed, settled } from "../core/model.ts";
import { FigureView } from "./figure.tsx";
import css from "./garden.module.css";

export type Way = "outline" | "graph";
export type Acts = {
	/** Saves of the note forms open now: Send together runs them first. */
	readonly writing: Set<() => Promise<boolean>>;
	touch(touch: Static<typeof Touch>): Promise<boolean>;
	note(part: string | null, quote: string, text: string): Promise<boolean>;
	drop(note: string): Promise<boolean>;
	edit(part: string | null): Promise<boolean>;
};
/** The one thing the person writes now. */
export type Doing = { readonly kind: "note" | "edit"; readonly part: string } | undefined;
export type Shared = {
	readonly garden: Garden;
	readonly rows: readonly Placed[];
	readonly notes: readonly NoteRow[];
	readonly fresh: ReadonlySet<string>;
	/** What the person may do; none for a reader, or on an old version. */
	readonly act: Acts | undefined;
	readonly doing: Doing;
	setDoing(doing: Doing): void;
	/** What the person opened or closed; the rest stands as `folded` says. */
	readonly open: ReadonlyMap<string, boolean>;
	setOpen(parts: readonly string[], open: boolean): void;
	/** How many questions wait. */
	readonly asks: number;
	goTo(part: string): void;
	onHistory(part: string): void;
	readonly editing: string | null;
};

export function Outline(shared: Shared) {
	return (
		<div className={css.outline}>
			<Body blocks={shared.garden.body} parent={undefined} shared={shared} />
		</div>
	);
}

function Body({ blocks, parent, shared }: { blocks: readonly Block[]; parent: Part | undefined; shared: Shared }) {
	let n = 0;
	const editing = parent !== undefined && shared.doing?.kind === "edit" && shared.doing.part === parent.id;
	return blocks.map((block, i) => {
		if (isPart(block)) return <PartView key={block.id} parent={parent} part={block} shared={shared} />;
		if (block.kind === "figure") return <FigureView figure={block} key={`f${i}`} />;
		const at = n++;
		if (editing && block.at !== null) return <TextEdit key={`t${i}`} n={at} part={parent} shared={shared} text={block.text} />;
		return (
			<div className={css.text} data-garden-text="" key={`t${i}`}>
				<Markdown components={imageLinks} text={block.text} />
			</div>
		);
	});
}

export function PartView({ part, parent, shared }: { part: Part; parent: Part | undefined; shared: Shared }) {
	const { rows, notes, fresh, act, doing, setDoing } = shared;
	const placed = rows.find((row) => row.part.id === part.id);
	const own = notes.filter((note) => note.part === part.id);
	const hasMore = part.body.length > 0 || (part.kind === "ask" && part.answer === null);
	const writing = doing?.part === part.id ? doing.kind : undefined;
	const shown = writing !== undefined || (shared.open.get(part.id) ?? (placed === undefined || !folded(placed, parent, shared.asks)));
	const option = parent?.kind === "choice";
	return (
		<section className={css.part} data-fresh={fresh.has(part.id) || undefined} data-kind={part.kind} data-off={off(part, parent) || undefined} data-part={part.id}>
			<div className={css.row}>
				<Mark act={act} parent={parent} part={part} />
				<button aria-expanded={hasMore ? shown : undefined} className={css.name} disabled={!hasMore && own.length === 0} onClick={() => shared.setOpen([part.id], !shown)} type="button">
					<span className={css.number}>{placed?.number}</span>
					<span className={css.partTitle}>{part.title}</span>
					<Said part={part} />
					<Checked part={part} />
					{hasMore && !shown ? <span aria-hidden="true" className={css.more}>…</span> : null}
				</button>
				<span className={css.tools}>
					{act === undefined ? null : (
						<Tool label={`Note on ${part.title}`} on={writing === "note"} onClick={() => setDoing(writing === "note" ? undefined : { kind: "note", part: part.id })}>
							<ChatBubbleIcon />
						</Tool>
					)}
					{act === undefined || !editable(part) ? null : (
						<Tool label={`Edit ${part.title}`} on={writing === "edit"} onClick={() => { void act.edit(writing === "edit" ? null : part.id); setDoing(writing === "edit" ? undefined : { kind: "edit", part: part.id }); }}>
							<EditIcon />
						</Tool>
					)}
					<Tool label={`History of ${part.title}`} onClick={() => shared.onHistory(part.id)}><HistoryIcon /></Tool>
				</span>
			</div>
			<Needs part={part} shared={shared} />
			{writing === "note" && act !== undefined ? <NoteForm act={act} done={() => setDoing(undefined)} part={part.id} quote="" /> : null}
			{own.map((note) => <NoteLine act={act} key={note.id} note={note} />)}
			{shown && hasMore ? (
				<div className={css.body}>
					{writing === "edit" && act !== undefined ? <Editing act={act} part={part} setDoing={setDoing} /> : null}
					<Body blocks={part.body} parent={part} shared={shared} />
					{part.kind === "ask" && part.answer === null ? <Answers act={act} ask={part} /> : null}
				</div>
			) : null}
			{part.kind === "ask" && part.answer !== null ? <p className={css.answer}>{part.answer}</p> : null}
			{shown && part.from.length > 0 ? <From from={part.from} /> : null}
			{option && act !== undefined ? <Pick act={act} choice={parent as Choice} part={part} /> : null}
		</section>
	);
}

const off = (part: Part, parent: Part | undefined) =>
	(parent?.kind === "choice" && parent.pick !== null && parent.pick !== part.id) || (part.kind === "node" && part.state === "dropped") || (part.kind === "claim" && part.standing === "overturned");
const editable = (part: Part) => part.body.some((block) => block.kind === "text" && block.at !== null);

function Tool({ label, on, onClick, children }: { label: string; on?: boolean; onClick(): void; children: ReactNode }) {
	return <button aria-label={label} aria-pressed={on} className={css.tool} onClick={onClick} title={label} type="button">{children}</button>;
}

/** The state as a mark; a node's is a tick for whoever may write. */
export function Mark({ part, parent, act }: { part: Part; parent?: Part | undefined; act: Acts | undefined }) {
	if (part.kind === "node" && parent?.kind !== "choice" && part.state !== null) {
		const done = part.state === "done";
		const mark = <span className={css.mark} data-state={part.state} />;
		if (act === undefined || part.at === null || part.state === "dropped") return mark;
		return (
			<button aria-checked={done} aria-label={`${part.title}: ${part.state}`} className={css.tick} onClick={() => void act.touch({ id: part.id, state: done ? "todo" : "done" })} role="checkbox" title={done ? "Done: press to take back" : "Mark done"} type="button">
				{mark}
			</button>
		);
	}
	if (parent?.kind === "choice") return <span className={css.mark} data-state={parent.pick === part.id ? "picked" : "option"} />;
	return <span className={css.mark} data-state={part.kind === "node" ? "group" : part.kind === "claim" ? part.standing : part.kind === "choice" ? (part.pick === null ? "open" : "group") : part.answer === null ? "ask" : "done"} />;
}

const WORDS: Record<string, string> = { doing: "in progress", waiting: "waiting", idea: "idea", dropped: "dropped", assumed: "assumed", supported: "supported", insight: "insight", overturned: "overturned" };
/** The state in a word, where the mark alone would leave a doubt. */
export function Said({ part }: { part: Part }) {
	const word = part.kind === "node" ? WORDS[part.state ?? ""] : part.kind === "claim" ? WORDS[part.standing] : part.kind === "choice" && part.pick === null ? "to choose" : undefined;
	return word === undefined ? null : <span className={css.said} data-state={part.kind === "node" ? part.state : part.kind === "claim" ? part.standing : "open"}>{word}</span>;
}

/** A check older than a week is said, quietly. */
function Checked({ part }: { part: Part }) {
	if (part.checked === null || part.checked >= dayBack(7)) return null;
	return <span className={css.said}>checked {dayWords(part.checked)}</span>;
}
/** The day `days` ago, here, as the garden's code writes days. */
export const dayBack = (days: number) => new Date(Date.now() - days * 86_400_000).toLocaleDateString("sv");
/** A day as people say it, its year only when it is another. */
export const dayWords = (day: string) => new Date(`${day}T12:00`).toLocaleDateString("en", { month: "short", day: "numeric", ...(day.slice(0, 4) === dayBack(0).slice(0, 4) ? {} : { year: "numeric" }) });
export const isDay = (text: string) => /^\d{4}-\d\d-\d\d$/.test(text);

function Needs({ part, shared }: { part: Part; shared: Shared }) {
	const waits = part.needs.map((id) => shared.rows.find((row) => row.part.id === id)).filter((row) => row !== undefined && !settled(row.part)) as Placed[];
	if ((waits.length === 0 && part.waits.length === 0) || (part.kind === "node" && part.state === "done")) return null;
	return (
		<p className={css.needs}>
			{waits.length > 0 ? "after " : ""}
			{waits.map((row, i) => (
				<span key={row.part.id}>{i > 0 ? ", " : ""}<button className={css.jump} onClick={() => shared.goTo(row.part.id)} type="button">{row.number} {row.part.title}</button></span>
			))}
			{part.waits.length > 0 ? `${waits.length > 0 ? "; " : ""}waits for ${part.waits.map((one) => (isDay(one) ? dayWords(one) : one)).join(", ")}` : ""}
		</p>
	);
}

function Pick({ part, choice, act }: { part: Part; choice: Choice; act: Acts }) {
	if (choice.at === null) return null;
	if (choice.pick === null) return <div className={css.pick}><Button data-garden-pick={part.id} density="compact" hierarchy="secondary" onClick={() => void act.touch({ id: choice.id, pick: part.id })}>Pick this</Button></div>;
	return choice.pick === part.id ? <div className={css.pick}><button className={css.quiet} onClick={() => void act.touch({ id: choice.id, pick: null })} type="button">Picked · undo</button></div> : null;
}

function Answers({ ask, act }: { ask: Ask; act: Acts | undefined }) {
	const [own, setOwn] = useState("");
	const answer = (text: string) => void act?.touch({ id: ask.id, answer: text });
	return (
		<div className={css.options}>
			{ask.options.map((option) => (
				<div className={css.option} key={option.name}>
					<Button data-garden-answer="" density="compact" disabled={act === undefined || ask.at === null} hierarchy={option.name === ask.suggest ? "primary" : "secondary"} onClick={() => answer(option.name)}>{option.label ?? option.name}</Button>
					<span className={css.optionWords}>
						{option.name === ask.suggest ? <span className={css.suggested}>Suggested. </span> : null}
						{option.gain === undefined ? null : <span>{option.gain} </span>}
						{option.cost === undefined ? null : <span className={css.cost}>Cost: {option.cost}</span>}
					</span>
				</div>
			))}
			{act === undefined || ask.at === null ? null : (
				<form className={css.ownAnswer} onSubmit={(event) => { event.preventDefault(); if (own.trim() !== "") answer(own.trim()); }}>
					<input aria-label="Your own answer" onChange={(event) => setOwn(event.currentTarget.value)} placeholder="Or in your own words" value={own} />
					{own.trim() === "" ? null : <Button density="compact" hierarchy="secondary" type="submit">Answer</Button>}
				</form>
			)}
		</div>
	);
}

function From({ from }: { from: readonly string[] }) {
	return (
		<p className={css.from}>
			From: {from.map((one, i) => <span key={one}>{i > 0 ? "; " : ""}{/^https:\/\//.test(one) ? <a href={one} rel="noopener noreferrer" target="_blank">{one.replace(/^https:\/\//, "")}</a> : <code>{one}</code>}</span>)}
		</p>
	);
}

/** The gardener keeps off a part while its passage is open: said again as long as it is. */
function Editing({ part, act, setDoing }: { part: Part; act: Acts; setDoing(doing: Doing): void }) {
	const latest = useRef(act);
	latest.current = act;
	useEffect(() => {
		const timer = setInterval(() => void latest.current.edit(part.id), 45_000);
		return () => clearInterval(timer);
	}, [part.id]);
	return (
		<div className={css.editingBar} role="status">
			The gardener leaves this part alone while you write.
			<button className={css.quiet} onClick={() => { void act.edit(null); setDoing(undefined); }} type="button">Done</button>
		</div>
	);
}

function TextEdit({ part, n, text, shared }: { part: Part; n: number; text: string; shared: Shared }) {
	const [value, setValue] = useState(text);
	const save = async () => {
		if (value.trim() === text.trim() || (await shared.act?.touch({ id: part.id, n, was: text, text: value })) === true) shared.setDoing(undefined);
	};
	return (
		<div className={css.textEdit}>
			<TextArea aria-label={`Text of ${part.title}`} autoFocus={n === 0} data-garden-edit="" onChange={(event) => setValue(event.currentTarget.value)} onKeyDown={(event) => { if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) void save(); }} rows={Math.min(14, value.split("\n").length + 1)} value={value} />
			<div className={css.formRow}>
				<Button data-garden-save="" density="compact" hierarchy="primary" onClick={() => void save()}>Save</Button>
				<Button density="compact" hierarchy="tertiary" onClick={() => { void shared.act?.edit(null); shared.setDoing(undefined); }}>Cancel</Button>
			</div>
		</div>
	);
}

export function NoteForm({ part, quote, act, done }: { part: string | null; quote: string; act: Acts; done(): void }) {
	const [text, setText] = useState("");
	const save = async () => {
		if (text.trim() === "") return true;
		const kept = await act.note(part, quote, text.trim());
		if (kept) done();
		return kept;
	};
	useEffect(() => {
		act.writing.add(save);
		return () => void act.writing.delete(save);
	});
	return (
		<div className={css.noteForm} data-garden-note-form="">
			{quote === "" ? null : <span className={css.quote}>{quote}</span>}
			<TextArea aria-label="Note" autoFocus onChange={(event) => setText(event.currentTarget.value)} onKeyDown={(event) => { if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) void save(); if (event.key === "Escape") done(); }} placeholder="What should change, or what do you ask?" rows={2} value={text} />
			<div className={css.formRow}>
				<Button data-garden-note-save="" density="compact" disabled={text.trim() === ""} hierarchy="primary" onClick={() => void save()}>Add note</Button>
				<Button density="compact" hierarchy="tertiary" onClick={done}>Cancel</Button>
			</div>
		</div>
	);
}

function NoteLine({ note, act }: { note: NoteRow; act: Acts | undefined }) {
	const [open, setOpen] = useState(false);
	if (note.state === "done" && !open)
		return <button className={css.noteDone} data-garden-note="done" onClick={() => setOpen(true)} type="button">Your note, taken up in #{note.n}</button>;
	return (
		<div className={css.note} data-garden-note={note.state}>
			{note.quote === "" ? null : <span className={css.quote}>{note.quote}</span>}
			<span>{note.text}</span>
			<span className={css.noteState}>
				{note.state === "draft" ? "not sent yet" : note.state === "sent" ? "with the gardener" : `taken up in #${note.n}`}
				{note.state === "draft" && act !== undefined ? <button className={css.quiet} onClick={() => void act.drop(note.id)} type="button">Remove</button> : null}
			</span>
		</div>
	);
}
