// HC Auto Compact (MIT, © 2026 deephbz). Conversation-local owner intent. Authority: BudgetStatus, not the result of an edit.
// Working-window precedent: hc-auto-compact/src/budget.mjs and AmPi 3800908da:apps/ampi/src/plugins/compact.ts.
// Presentation: rows inside the Auto Compact panel (compact/Hud.tsx). Each fact once, in plain words, no formula letters.
import { Button } from "@earendil-works/elanor-react";
import { useAction, useHeld, useMe } from "@earendil-works/p4/v1/web";
import { type ReactNode, useState } from "react";
import css from "../compact/hud.module.css";
import type { EvidenceTarget } from "../evidence/projection.ts";
import { type Change, BudgetControl, type Status } from "./contract.ts";
import { COLD_OVERHEAD, DEFAULT_RESERVE, minimumWorking, nativeFloor, TOO_SMALL, triggerFloor } from "./floor.ts";
import { planner } from "./fork.ts";

type Props = EvidenceTarget & { status: Status; last?: string | undefined; onRefresh: () => void };
type Target = NonNullable<Status["target"]>;
type Reading = NonNullable<Status["reading"]>;
// Display copy only. Eligibility comes from planner().
const NAMES: Record<string, string> = {
	"deepseek-flash": "DeepSeek Flash",
	"claude-fable-5-2": "Claude Fable 5.2",
	"claude-sonnet-5-5": "Claude Sonnet 5.5",
	"gemini-helium": "Gemini Helium",
};
const count = (n: number) => n.toLocaleString("en-US");
// Causes may arrive with or without a final stop; show exactly one.
const sentence = (text: string) => (/[.!?]$/.test(text.trim()) ? text.trim() : `${text.trim()}.`);
const money = (n: number) => `$${n >= 1 ? n.toFixed(2) : n.toPrecision(2)}`;

type Draft = Pick<NonNullable<Status["budget"]>, "working" | "percent" | "keepset">;

// A forecast is not an eligibility decision. The actual cut and declarations can change before dispatch.
function forecast(target: Target, draft: Draft, overhead?: number) {
	const cap = planner(target)?.cap;
	if (!cap) return;
	const { keepRecent, capacity, reserve } = target;
	const { percent, working, keepset } = draft;
	const floor = (w: number) => triggerFloor({
		keepRecent, working: w, keepset, plannerCap: cap, overhead: overhead ?? COLD_OVERHEAD,
	});
	if (Math.ceil(working * percent / 100) >= floor(working)) return;
	const smallest = minimumWorking(percent, capacity, reserve, floor, working + 1);
	const need = smallest === undefined
		? `No larger budget fits a planned summary at ${percent}% with this estimate.`
		: `Estimated budget for a planned summary: about ${count(smallest)} at ${percent}%.`;
	return overhead === undefined
		? `Compaction may be native until measured. Allowing ${count(COLD_OVERHEAD)} tokens for system and tools. ${need}`
		: `At this size compaction is native, not planned. ${need} Last request: about ${count(overhead)} tokens for system and tools.`;
}

/** Where the budget comes from and how it compacts, or why it is not in force: the panel's one muted sub-line. */
export function budgetSource(status: Status, owner: boolean) {
	const { phase, budget, inherited, serverDefault, cause } = status;
	const why = cause ? ` · ${cause}` : "";
	const from = inherited ? "Server default" : "This conversation";
	const warning = budget && status.target && forecast(status.target, budget, status.overhead);
	const route = warning ?? (budget && planner(budget) ? "planner (cache-sharing)" : "native summary");
	switch (phase) {
		case "active":
			return status.applied ? `${from} · ${route}` : `${from} · not applied${why}`;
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

// Measured usage only. Prefix equality is eligibility, never a cache read.
function usage(r: Reading) {
	return [
		r.prompt !== undefined && `prompt ${count(r.prompt)}`,
		r.cacheRead !== undefined && `read from cache ${count(r.cacheRead)}`,
		r.cacheWrite !== undefined && `written to cache ${count(r.cacheWrite)}`,
		r.output !== undefined && `output ${count(r.output)}`,
	]
		.filter(Boolean)
		.join(" · ");
}

// Seconds: one decimal under 10 s (or always with `digits`), whole seconds above.
const seconds = (ms: number, digits?: number) =>
	`${(ms / 1000).toFixed(digits ?? (ms < 10_000 ? 1 : 0))} s`;

/** Tool results by fate. The split by offer needs `offered`; legacy rows show kept and dropped only. */
function results(r: Reading) {
	const kept = r.kept.length,
		dropped = r.dropped.length;
	const split = r.carried
		? ` (${r.carried.length} carried, ${kept - r.carried.length} newly kept)`
		: "";
	if (r.offered === undefined) return kept + dropped > 0 ? `Tool results · ${kept} kept${split} · ${dropped} dropped` : undefined;
	const recognised = kept + dropped;
	if (recognised === 0) return "Tool results · none recognised";
	return `Tool results · ${recognised} recognised, ${r.offered} offered · ${kept} kept${split} · ${dropped} dropped (${recognised - r.offered} not offered, ${r.offered - kept} offered and not chosen)`;
}

/**
 * One line ("Last planner run: planned · 96% from cache · $0.031 · 41 s · kept 0 of 212 · installed #3259"); the full
 * receipt one click away, with every measured field and the ids.
 */
function Receipt({ reading: r }: { reading: Reading }) {
	const skipped = r.status === "declined" && r.cause === TOO_SMALL;
	const cached =
		r.cacheRead !== undefined && r.prompt ? `${Math.round((100 * r.cacheRead) / r.prompt)}% from cache` : undefined;
	const carried = r.carried ?? [];
	const fresh = r.kept.filter((id) => !carried.includes(id));
	const kept =
		r.offered !== undefined
			? r.offered === 0
				? "none eligible"
				: r.kept.length === 0
					? `chose none of ${r.offered} offered`
					: `kept ${r.kept.length} of ${r.offered}`
			: r.kept.length > 0
				? `kept ${r.kept.length}`
				: undefined;
	const line = skipped
		? "skipped · native compaction ran"
		: [
				r.status,
				r.status !== "planned" ? r.cause : undefined,
				cached,
				r.cost !== undefined && money(r.cost),
				r.durationMs !== undefined && seconds(r.durationMs),
				kept,
				r.status === "planned" && !kept ? r.cause : undefined,
				r.installed !== undefined && `installed #${r.installed}`,
			]
				.filter(Boolean)
				.join(" · ");
	// Plain units in the text; exact milliseconds in the title.
	const timing = [
		r.durationMs !== undefined && `Planner call ${seconds(r.durationMs, 1)}`,
		r.firstTokenMs !== undefined && `first token ${seconds(r.firstTokenMs, 1)}`,
	]
		.filter(Boolean)
		.join(" · ");
	const exact = [
		r.durationMs !== undefined && `planner call ${count(r.durationMs)} ms`,
		r.firstTokenMs !== undefined && `first token ${count(r.firstTokenMs)} ms`,
	]
		.filter(Boolean)
		.join(" · ");
	const fates = results(r);
	return (
		<details className={css.receipt} data-budget-reading={r.status}>
			<summary>Last planner run: {line}</summary>
			{skipped ? (
				// A size skip is not a failure: native compaction ran for that task and nothing latched.
				<p>
					Task #{r.task} · skipped. {sentence(r.cause!)} Native compaction ran instead.
				</p>
			) : (
				<p>
					Task #{r.task} · {r.status}
					{r.cause && ` · ${sentence(r.cause)}`}
				</p>
			)}
			{timing && <p title={exact}>{timing}.</p>}
			<p>
				Input prefix {r.prefixMatched ? "matched" : "not confirmed"}.{usage(r) && ` ${usage(r)}.`}
			</p>
			<p>
				{r.cost !== undefined && <>Cost {money(r.cost)} · </>}Cut before #{r.firstKept}.{" "}
				{r.installed !== undefined
					? `Installed summary #${r.installed}.`
					: "This report does not confirm installation."}
			</p>
			{fates && <p>{fates}</p>}
			{carried.length > 0 && <p>Carried: #{carried.join(", #")}</p>}
			{fresh.length > 0 && (
				<p>
					{r.carried ? "Newly kept" : "Kept"}: #{fresh.join(", #")}
				</p>
			)}
			{r.dropped.length > 0 && (
				<details className={css.ids} data-budget-dropped="">
					<summary>Dropped ids ({r.dropped.length})</summary>
					<p>#{r.dropped.join(", #")}</p>
				</details>
			)}
			{r.status === "uncertain" && <p>Planner paused. Check costs before reapplying.</p>}
		</details>
	);
}

export function BudgetControls({ session, conversation, status, last, onRefresh }: Props) {
	const me = useMe();
	const owner = me?.kind === "person" && me.owner;
	const hold = useHeld(BudgetControl, owner ? {} : undefined, []);
	const held = hold.kind === "ready" ? hold.held : undefined;
	const action = useAction(held);
	const [notice, tell] = useState("");
	const { target, budget, revision, reading, serverDefault, inherited } = status;
	const locked = action.pending;
	// fork.ts's planner() is the single eligibility source; the worker's ready repeats it with live facts.
	const plan = target && planner({ provider: target.provider, model: target.model });
	// Latched for the current revision only; apply at this revision or Reset clears it.
	const { disarmed } = status;
	const editable =
		status.ready &&
		target?.enabled &&
		(status.phase === "off" || (status.phase === "active" && status.applied));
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
	// Re-arm = apply the saved settings again at this revision, never the draft.
	const rearm =
		held && editable && budget && target
			? () =>
					change({
						provider: target.provider,
						model: target.model,
						capacity: target.capacity,
						reserve: target.reserve,
						working: budget.working,
						percent: budget.percent,
						keepset: budget.keepset,
					})
			: undefined;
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
			{disarmed && (
				<p className={css.alert} data-budget-disarmed={disarmed.source}>
					Paused after a failed attempt: {sentence(disarmed.cause)}{" "}
					{rearm ? (
						<button
							type="button"
							className={css.link}
							data-budget-rearm=""
							disabled={locked}
							title={`Task #${disarmed.task} · ${disarmed.source === "planner" ? "planner" : "native compaction"}`}
							onClick={rearm}
						>
							Re-arm
						</button>
					) : (
						"The owner can re-arm it."
					)}
				</p>
			)}
			{(action.pending || notice) && (
				<p role="status" className={css.message} data-budget-message="">
					{action.pending ? "Saving…" : notice}
				</p>
			)}
			{last && <p className={css.muted}>{last}</p>}
			{reading && <Receipt reading={reading} />}
			{held && editable ? (
				<Editor
					key={JSON.stringify([session, conversation, revision, target])}
					target={target}
					cap={plan?.cap}
					overhead={status.overhead}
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
							Budget {count(budget.working)} · compact at {budget.percent}% ·{" "}
							{planner(budget) ? (budget.keepset ? "Keepset on" : "Keepset off") : "native summary"}
						</p>
					)}
					{linked && <div className={css.actions}>{links}</div>}
				</>
			)}
			{held && serverDefault && (
				<DefaultEditor
					key={serverDefault.revision}
					target={target}
					overhead={status.overhead}
					working={serverDefault.working}
					locked={locked}
					save={setDefault}
				/>
			)}
		</div>
	);
}

function DefaultEditor({ working, locked, save, target, overhead }: {
	working: number; locked: boolean; save: (value: number) => void; target?: Target; overhead?: number;
}) {
	const [draft, setDraft] = useState(String(working));
	const value = Number(draft);
	const warning = target && value > 0 && Number.isSafeInteger(value * 100) && (
		value + DEFAULT_RESERVE > target.capacity || value < nativeFloor(target.keepRecent)
			? "The server default does not fit this model or policy."
			: !planner(target) ? "This model compacts natively."
			: forecast({ ...target, reserve: DEFAULT_RESERVE }, { working: value, percent: 100, keepset: true }, overhead)
	);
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
				Applies to conversations without their own choice. At 100%, eligible models can use a paid planner call
				that resends the active prefix, with Keepset on: summaries may keep sensitive tool results. Cache reuse is not
				guaranteed. Native summaries can also cost. Models need room for the budget plus 80,000 tokens of reserve;
				others stay native. Enter 0 to remove the default.
			</p>
			{warning && <p className={css.note}>For this model: {warning}</p>}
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
	cap,
	overhead,
	budget,
	locked,
	change,
	children,
}: {
	target: Target;
	cap?: number;
	overhead?: number;
	budget: Status["budget"];
	locked: boolean;
	change: (next: NonNullable<Change["next"]>) => void;
	children: ReactNode;
}) {
	const { provider, model, reserve, capacity, keepRecent } = target;
	// A first draft that fits the window: 200,000, or the window less its reserve when that is smaller.
	const [w, setW] = useState(String(budget?.working ?? Math.min(200000, capacity - reserve)));
	const [p, setP] = useState(String(budget?.percent ?? 90));
	const [keepset, setKeepset] = useState(!!cap && (budget?.keepset ?? false));
	const working = Number(w),
		percent = Number(p);
	const trigger = Math.ceil((working * percent) / 100);
	const blocking = capacity - reserve;
	const floor = nativeFloor(keepRecent);
	const smallest = minimumWorking(percent, capacity, reserve, () => floor);
	const error =
		!/^\d+$/.test(w) || working < 1 || working > capacity
			? `Enter a whole budget from 1 to ${count(capacity)}.`
			: !/^\d+$/.test(p) || percent < 1 || percent > 100
				? "Enter a whole percent from 1 to 100."
				: trigger < floor
					? smallest !== undefined
						? `Smallest native budget for this model: ${count(smallest)}`
						: `No workable budget at ${percent}% for this model.`
					: trigger > blocking
						? `Compacting at ${count(trigger)} is past the window less its reserve (${count(blocking)}).`
						: undefined;
	const dirty = !budget || working !== budget.working || percent !== budget.percent || keepset !== budget.keepset;
	const warning = dirty && !error && forecast(target, { working, percent, keepset }, overhead);
	return (
		<fieldset className={css.form} disabled={locked} aria-label={`Budget for this conversation · ${NAMES[model] ?? model}`}>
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
			{cap ? (
				<label className={css.row}>
					<span>Keep selected tool results</span>
					<input
						className={css.switch}
						type="checkbox"
						role="switch"
						name="keepset"
						checked={keepset}
						onChange={(e) => setKeepset(e.target.checked)}
					/>
				</label>
			) : (
				<p className={css.muted}>This model compacts natively.</p>
			)}
			<p aria-live="polite" className={error ? css.error : css.muted}>
				{error ?? (dirty ? `With these settings, compaction starts at ${count(trigger)} tokens.` : "")}
			</p>
			{warning && <p className={css.note} data-budget-forecast="" aria-live="polite">{warning}</p>}
			{dirty && !error && cap ? (
				// The cost and privacy disclosure, only while a change waits for Apply.
				<p className={css.note} data-budget-planner="">
					Native compaction can also cost. A planned summary sends the active input prefix again to the same{" "}
					{NAMES[model] ?? model} provider, so it can serve it from its cache. No tools run. Cache reuse is not
					guaranteed: you may pay for the input, up to {count(cap)} output tokens and a native fallback.
					{keepset && " Kept tool results can carry sensitive output into summaries and later prompts."}
				</p>
			) : null}
			<div className={css.actions}>
				<Button
					density="compact"
					hierarchy="primary"
					data-budget-apply=""
					disabled={locked || !!error || !dirty}
					onClick={() => change({ provider, model, capacity, reserve, working, percent, keepset })}
				>
					Apply
				</Button>
				{children}
			</div>
		</fieldset>
	);
}
