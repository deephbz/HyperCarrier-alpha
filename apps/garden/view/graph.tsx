// The same parts, a line each, beside their graph: a dot per part, a lane from each part others wait for. The order is
// the outline's, so nothing moves between the two; pressing a line opens its details in place.
import { useMemo, useState } from "react";
import { lanes } from "../core/lanes.ts";
import { type Part, type Placed } from "../core/model.ts";
import css from "./garden.module.css";
import { PartView, Said, type Shared } from "./outline.tsx";

const ROW = 34;
const LANE = 14;
const PAD = 12;

export function Graph(shared: Shared) {
	const { rows, goTo } = shared;
	const { width, lane, links } = useMemo(() => lanes(rows), [rows]);
	const [open, setOpen] = useState<string>();
	const at = new Map(rows.map(({ part }, i) => [part.id, i]));
	const by = new Map(rows.map((row) => [row.part.id, row]));
	const x = (id: string) => PAD + lane.get(id)! * LANE;
	const y = (id: string) => at.get(id)! * ROW + ROW / 2;
	const inline = width * LANE + PAD;
	const chosen = open === undefined ? undefined : by.get(open);
	return (
		<div className={css.graph}>
			<div className={css.graphRows} style={{ paddingInlineStart: inline }}>
				<svg aria-hidden="true" className={css.lanes} height={rows.length * ROW} width={inline}>
					{links.map(({ from, to, kind }) => {
						const [x1, y1, x2, y2] = [x(from), y(from), x(to), y(to)];
						const turn = Math.min(10, Math.abs(y2 - y1) / 2) * Math.sign(y2 - y1);
						return <path className={css.link} d={x1 === x2 ? `M${x1},${y1}V${y2}` : `M${x1},${y1}V${y2 - turn}Q${x1},${y2} ${x1 + Math.sign(x2 - x1) * Math.min(10, Math.abs(x2 - x1))},${y2}H${x2}`} data-hot={open === from || open === to || undefined} data-kind={kind} key={`${from}>${to}>${kind}`} />;
					})}
					{rows.map(({ part, parent }) => <Dot key={part.id} parent={parent === null ? undefined : by.get(parent)?.part} part={part} x={x(part.id)} y={y(part.id)} />)}
				</svg>
				{rows.map((row) => <Line fresh={shared.fresh.has(row.part.id)} key={row.part.id} off={isOff(row, by)} onOpen={() => { setOpen(open === row.part.id ? undefined : row.part.id); goTo(row.part.id); }} open={open === row.part.id} row={row} />)}
			</div>
			{chosen === undefined ? null : (
				<aside className={css.detail}>
					<PartView part={chosen.part} parent={chosen.parent === null ? undefined : by.get(chosen.parent)?.part} shared={shared} />
				</aside>
			)}
		</div>
	);
}

const isOff = (row: Placed, by: ReadonlyMap<string, Placed>): boolean => {
	const { part, parent } = row;
	const over = parent === null ? undefined : by.get(parent);
	if ((part.kind === "node" && part.state === "dropped") || (part.kind === "claim" && part.standing === "overturned")) return true;
	if (over?.part.kind === "choice" && over.part.pick !== null && over.part.pick !== part.id) return true;
	return over !== undefined && isOff(over, by);
};

function Line({ row, open, off, fresh, onOpen }: { row: Placed; open: boolean; off: boolean; fresh: boolean; onOpen(): void }) {
	return (
		<button aria-expanded={open} className={css.line} data-fresh={fresh || undefined} data-off={off || undefined} data-part={open ? undefined : row.part.id} onClick={onOpen} style={{ blockSize: ROW, paddingInlineStart: row.depth * 10 }} type="button">
			<span className={css.number}>{row.number}</span>
			<span className={css.lineTitle}>{row.part.title}</span>
			<Said part={row.part} />
		</button>
	);
}

function Dot({ part, parent, x, y }: { part: Part; parent: Part | undefined; x: number; y: number }) {
	const state = parent?.kind === "choice" ? (parent.pick === part.id ? "picked" : "option") : part.kind === "node" ? (part.state ?? "group") : part.kind === "claim" ? part.standing : part.kind === "ask" ? (part.answer === null ? "ask" : "done") : part.pick === null ? "open" : "group";
	return part.kind === "choice" || part.kind === "ask" ? <rect className={css.dot} data-state={state} height={9} transform={`rotate(45 ${x} ${y})`} width={9} x={x - 4.5} y={y - 4.5} /> : <circle className={css.dot} cx={x} cy={y} data-state={state} r={part.kind === "claim" ? 4 : 5} />;
}
