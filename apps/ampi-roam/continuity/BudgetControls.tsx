// HC Auto Compact (MIT, © 2026 deephbz). Conversation-local owner intent. Authority: BudgetStatus, not the result of an edit.
// Presentation: rows inside the Auto Compact panel (compact/Hud.tsx). Each fact once, in plain words, no formula letters.
import { Button } from "@earendil-works/elanor-react";
import { useAction, useHeld, useMe } from "@earendil-works/pi-roam/v1/web";
import { type ReactNode, useState } from "react";
import css from "../compact/hud.module.css";
import type { EvidenceTarget } from "../evidence/projection.ts";
import { type Change, BudgetControl, type Status } from "./contract.ts";
import { leftModel } from "./compile.ts";
import { DEFAULT_RESERVE, minimumWorking, nativeFloor } from "./floor.ts";
import type { Receipt } from "./types.ts";

type Props = EvidenceTarget & { status: Status; last?: string | undefined; onRefresh: () => void };
type Target = NonNullable<Status["target"]>;
const count = (n: number) => n.toLocaleString("en-US");
const money = (n: number) => `$${n >= 1 ? n.toFixed(2) : n.toPrecision(2)}`;

/** Where the budget comes from, or why it is not in force: the panel's one muted sub-line. */
export function budgetSource(status: Status, owner: boolean) {
	const { phase, budget, inherited, serverDefault, cause, target } = status;
	const why = cause ? ` · ${cause}` : "";
	const from = inherited ? "Server default" : "This conversation";
	switch (phase) {
		case "active":
			if (status.applied) return from;
			return budget && target && leftModel(budget, target)
				? `${from} · saved, but it does not fit ${target.model}`
				: `${from} · not applied${why}`;
		case "pending":
			return `${from} · pending: not yet confirmed by the conversation${why}`;
		case "conflict":
			return `${from} · conflict: settings changed elsewhere${why}`;
		case "off":
			if (inherited && serverDefault?.working)
				return `Native settings · the server default does not fit this model or policy${why}`;
			if (inherited === false) return `This conversation · native settings${why}`;
			return `Native settings${owner ? " · no budget" : ""}${why}`;
	}
}

/** The last compaction turn in one line. The cache read is the provider's own count. */
function outcome({ failed, prompt, cacheRead, cost }: Receipt) {
	return [
		failed ? "The last compaction turn gave no summary, so Pi Roam's own summarizer ran" : "Last summary written by this conversation's model",
		prompt > 0 && `${Math.round((100 * cacheRead) / prompt)}% from cache`,
		cost > 0 && money(cost),
	]
		.filter(Boolean)
		.join(" · ");
}

export function BudgetControls({ session, conversation, status, last, onRefresh }: Props) {
	const me = useMe();
	const owner = me?.kind === "person" && me.owner;
	const hold = useHeld(BudgetControl, owner ? {} : undefined, []);
	const held = hold.kind === "ready" ? hold.held : undefined;
	const action = useAction(held);
	const [notice, tell] = useState("");
	const { target, budget, revision, serverDefault, inherited } = status;
	const locked = action.pending;
	const editable =
		status.ready &&
		target?.enabled &&
		(status.phase === "off" || (status.phase === "active" && (status.applied || (!!budget && leftModel(budget, target)))));
	async function change(next?: Change["next"], mode?: Change["mode"]) {
		if (!held || locked) return;
		tell("");
		const result = await action.run((ctx) =>
			held.plain.apply({ session, conversation, revision, ...(next && { next }), ...(mode && { mode }) }, ctx),
		);
		if (result.kind === "busy") return;
		tell(result.kind === "done" ? result.value.message : "Change unconfirmed. Check policy before retrying.");
		onRefresh();
	}
	async function setDefault(working: number) {
		if (!held || locked || !serverDefault) return;
		tell("");
		const result = await action.run(ctx => held.plain.setDefault({ revision: serverDefault.revision, working }, ctx));
		tell(result.kind === "done" && result.value ? "Server default saved." : "Server default unconfirmed. Check the latest value.");
		onRefresh();
	}
	const links = (
		<>
			{held && inherited && editable && status.phase === "active" && (
				<button type="button" className={css.link} data-budget-native="" disabled={locked} onClick={() => change(undefined, "native")}>
					Use Pi Roam's native settings
				</button>
			)}
			{held && inherited === false && (
				<button type="button" className={css.link} data-budget-follow="" disabled={locked} onClick={() => change(undefined, "follow")}>
					Use server default
				</button>
			)}
			{held && !inherited && budget && (
				<button
					type="button"
					className={css.link}
					data-budget-reset=""
					disabled={locked}
					title="Restores the native setting from before this budget, unless it changed since. An inherited setting is written back explicitly, so later upstream changes may not follow."
					onClick={() => change()}
				>
					{status.phase === "pending" ? "Reconcile and remove budget" : "Remove budget"}
				</button>
			)}
		</>
	);
	const linked =
		!!held && ((inherited && editable && status.phase === "active") || inherited === false || (!inherited && !!budget));
	return (
		<div data-budget-controls={status.phase} className={css.budget}>
			<p className={css.muted} data-budget-source="" {...(inherited && { "data-budget-inherited": "" })}>
				{budgetSource(status, !!held)}
			</p>
			{(action.pending || notice) && (
				<p role="status" className={css.message} data-budget-message="">
					{action.pending ? "Saving…" : notice}
				</p>
			)}
			{last && <p className={css.muted}>{last}</p>}
			{status.last && (
				<p className={css.muted} data-budget-last={status.last.failed ? "native" : "turn"}>
					{outcome(status.last)}
				</p>
			)}
			{held && editable ? (
				<Editor
					key={JSON.stringify([session, conversation, revision, target])}
					target={target}
					budget={budget}
					locked={locked}
					change={change}
				>
					{links}
				</Editor>
			) : (
				<>
					{budget && (
						<p className={css.muted} data-budget-saved="">
							Budget {count(budget.working)} · compact at {budget.percent}%
						</p>
					)}
					{linked && <div className={css.actions}>{links}</div>}
				</>
			)}
			{held && serverDefault && (
				<DefaultEditor
					key={serverDefault.revision}
					target={target}
					working={serverDefault.working}
					locked={locked}
					save={setDefault}
				/>
			)}
		</div>
	);
}

function DefaultEditor({ working, locked, save, target }: {
	working: number; locked: boolean; save: (value: number) => void; target?: Target;
}) {
	const [draft, setDraft] = useState(String(working));
	const value = Number(draft);
	const misfit = target && value > 0 && (value + DEFAULT_RESERVE > target.capacity || value < nativeFloor(target.keepRecent));
	return (
		<details className={css.default} data-budget-default="">
			<summary>
				Server default {working ? count(working) : "off"} · <span className={css.linkText}>Change</span>
			</summary>
			<label className={css.row}>
				<span>Server budget</span>
				<input className={css.number} name="serverWorking" inputMode="numeric" value={draft} onChange={(e) => setDraft(e.target.value)} />
			</label>
			<p className={css.note}>
				Applies to conversations without their own choice. Compaction starts at this size on any model whose window
				has room for it plus 80,000 tokens of reserve; others keep Pi Roam's setting. Each compaction is one
				more paid turn. Enter 0 to remove the default.
			</p>
			{misfit && <p className={css.note}>The server default does not fit this model or policy.</p>}
			<div className={css.actions}>
				<Button
					density="compact"
					hierarchy="secondary"
					data-budget-default-save=""
					disabled={locked || !/^\d+$/.test(draft) || !Number.isSafeInteger(value * 100) || value === working}
					onClick={() => save(value)}
				>
					Save server default
				</Button>
			</div>
		</details>
	);
}

// Keep text drafts local to one revision, including empty and invalid input.
function Editor({
	target,
	budget,
	locked,
	change,
	children,
}: {
	target: Target;
	budget: Status["budget"];
	locked: boolean;
	change: (next: NonNullable<Change["next"]>) => void;
	children: ReactNode;
}) {
	const { provider, model, reserve, capacity, keepRecent } = target;
	// A first draft that fits the window: 200,000, or the window less its reserve when that is smaller.
	const [w, setW] = useState(String(budget?.working ?? Math.min(200000, capacity - reserve)));
	const [p, setP] = useState(String(budget?.percent ?? 90));
	const working = Number(w),
		percent = Number(p);
	const trigger = Math.ceil((working * percent) / 100);
	const blocking = capacity - reserve;
	const floor = nativeFloor(keepRecent);
	const smallest = minimumWorking(percent, capacity, reserve, floor);
	const error =
		!/^\d+$/.test(w) || working < 1 || working > capacity
			? `Enter a whole budget from 1 to ${count(capacity)}.`
			: !/^\d+$/.test(p) || percent < 1 || percent > 100
				? "Enter a whole percent from 1 to 100."
				: trigger < floor
					? smallest !== undefined
						? `Smallest budget for this model: ${count(smallest)}`
						: `No workable budget at ${percent}% for this model.`
					: trigger > blocking
						? `Compacting at ${count(trigger)} is past the window less its reserve (${count(blocking)}).`
						: undefined;
	const dirty = !budget || working !== budget.working || percent !== budget.percent;
	return (
		<fieldset className={css.form} disabled={locked} aria-label={`Budget for this conversation · ${model}`}>
			<label className={css.row}>
				<span>Budget</span>
				<input className={css.number} name="working" inputMode="numeric" value={w} onChange={(e) => setW(e.target.value)} />
			</label>
			<label className={css.row}>
				<span>Compact at</span>
				<span className={css.unit}>
					<input className={css.percent} name="percent" inputMode="numeric" value={p} onChange={(e) => setP(e.target.value)} />%
				</span>
			</label>
			<p aria-live="polite" className={error ? css.error : css.muted}>
				{error ?? (dirty ? `With these settings, compaction starts at ${count(trigger)} tokens.` : "")}
			</p>
			{dirty && !error && (
				// The cost and privacy disclosure, only while a change waits for Apply.
				<p className={css.note} data-budget-cost="">
					Each compaction is one more paid turn of this conversation's own model, read mostly from the provider's cache.
				</p>
			)}
			<div className={css.actions}>
				<Button
					density="compact"
					hierarchy="primary"
					data-budget-apply=""
					disabled={locked || !!error || !dirty}
					onClick={() => change({ provider, model, capacity, reserve, working, percent })}
				>
					Apply
				</Button>
				{children}
			</div>
		</fieldset>
	);
}
