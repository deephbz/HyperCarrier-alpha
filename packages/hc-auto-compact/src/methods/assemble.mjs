// Assemble a compaction plan with budgeted conversation prose and selected output.
// Callers supply Pi's active context projection; raw hidden history stays outside.

import { selectRarebits } from "@hypercarrier/rarebit/core";
import { clipUnits, estimateTokens, headUnits } from "./manifest.mjs";

const clip = (text, maxTokens) => {
  const maxChars = maxTokens * 4;
  if (text.length <= maxChars) return text;
  return `${headUnits(text, maxChars)}\n[… truncated, ${estimateTokens(text) - maxTokens} more tokens omitted]`;
};

/** Select newest Rarebit prose within the budget and render it oldest-first. */
export function renderRarebitRecord(branch, { budgetTokens }) {
  const { occurrences } = selectRarebits(branch);
  const picked = [];
  let used = 0;
  let omitted = 0;
  for (let i = occurrences.length - 1; i >= 0; i -= 1) {
    const occ = occurrences[i];
    const text = occ.text.trim();
    if (!text) continue;
    const label = occ.role === "user" ? "USER" : "AGENT";
    const block = `[${label}]\n${text}`;
    const cost = estimateTokens(block);
    if (used + cost > budgetTokens) {
      omitted += 1;
      continue;
    }
    used += cost;
    picked.push(block);
  }
  picked.reverse();
  const head = omitted ? [`[${omitted} older messages omitted for budget]`] : [];
  return { text: [...head, ...picked].join("\n\n"), tokens: used, count: picked.length, omitted };
}

/**
 * Resolve the agent's keep labels against the manifest, enforcing the budget
 * in the order the agent listed them. Unknown labels are reported, not fatal.
 */
export function resolveKeep(rounds, keepLabels, { budgetTokens, perItemTokens }) {
  const byLabel = new Map(rounds.map((round) => [round.label, round]));
  const kept = [];
  const unknown = [];
  const overBudget = [];
  let used = 0;
  for (const label of keepLabels ?? []) {
    const round = byLabel.get(String(label).trim());
    if (!round) {
      unknown.push(label);
      continue;
    }
    if (kept.includes(round)) continue;
    const cost = Math.min(round.tokens, perItemTokens);
    if (used + cost > budgetTokens) {
      overBudget.push(label);
      continue;
    }
    used += cost;
    kept.push(round);
  }
  kept.sort((a, b) => Number(a.label.slice(1)) - Number(b.label.slice(1)));
  return { kept, unknown, overBudget, tokens: used };
}

// A fence longer than any backtick run in the body keeps embedded fences and headings inside it.
const fence = (text) => "`".repeat(Math.max(3, ...[...text.matchAll(/`+/g)].map((m) => m[0].length + 1)));

export function renderKeptRounds(kept, { perItemTokens }) {
  return kept
    .map((round) => {
      const body = clip(round.resultText, perItemTokens);
      const marker = fence(body);
      return `### ${round.label} · ${round.name} ${JSON.stringify(round.args)}${round.isError ? " (error)" : ""}\n` +
        `${marker}\n${body}\n${marker}`;
    })
    .join("\n\n");
}

// The summary names at most DROPPED_RECENT_LIMIT dropped calls, so the agent can
// see what it already ran at a bounded cost: one count sentence plus at most
// DROPPED_RECENT_LIMIT lines of at most DROPPED_LINE_MAX_CHARS characters each.
// DROPPED_LINE_MAX_CHARS is the bound's authority (about 2,100 characters in
// total); the argument clip inside it only keeps the size and outcome visible.
export const DROPPED_RECENT_LIMIT = 10;
export const DROPPED_LINE_MAX_CHARS = 200;
const DROPPED_ARGS_MAX_CHARS = 120;
const DROPPED_ERROR_MARK = " · error";

// Pi's built-in tools that never change state. Any other tool, bash included,
// may change state, so a dropped call of it is listed before any read, newer
// or older.
export const READ_ONLY_TOOLS = new Set(["read", "grep", "find", "ls"]);

// Indexes of the listed calls, in time order: the newest calls that may change
// state first, then the newest read-only calls in the slots left. So an older
// edit displaces newer reads, and newer calls that may change state (bash
// included) can displace an older edit.
const selectDropped = (dropped) => {
  const newestFirst = dropped.map((round, at) => ({ at, reads: READ_ONLY_TOOLS.has(round.name) })).reverse();
  const chosen = [...newestFirst.filter((c) => !c.reads), ...newestFirst.filter((c) => c.reads)]
    .slice(0, DROPPED_RECENT_LIMIT).map((c) => c.at);
  return chosen.sort((a, b) => a - b);
};

// One dropped call: label, tool, clipped JSON arguments, size, and ` · error`
// when its result was an error. Never output text. The bound clips the call and
// keeps the error mark.
const droppedCallLine = (round) => {
  const args = clipUnits(JSON.stringify(round.args) ?? "", DROPPED_ARGS_MAX_CHARS);
  const mark = round.isError ? DROPPED_ERROR_MARK : "";
  return `${clipUnits(`- ${round.label} · ${round.name} ${args} · ${round.tokens} tok`, DROPPED_LINE_MAX_CHARS - mark.length)}${mark}`;
};

/**
 * Count of dropped rounds plus at most DROPPED_RECENT_LIMIT calls, newest last; "" when none.
 * Calls that may change state outrank read-only calls regardless of age (AC-1); among equals, newer wins.
 */
export function renderRecentDropped(dropped) {
  const total = dropped.length;
  if (total === 0) return "";
  const picked = selectDropped(dropped);
  const recent = picked.map((at) => dropped[at]);
  const older = total - recent.length;
  if (picked[0] !== total - recent.length) {
    const shown = new Set(picked);
    const reads = dropped.filter((round, at) => !shown.has(at) && READ_ONLY_TOOLS.has(round.name)).length;
    const calls = (n) => `${n} ${n === 1 ? "call" : "calls"}`;
    const omitted = reads === older ? `${reads} read-only ${reads === 1 ? "call" : "calls"}` : `${calls(older)} not listed, ${reads} of them read-only`;
    const tail = reads === older ? `${omitted} not listed` : omitted;
    return [`${total} earlier tool outputs were dropped. ${recent.length} calls listed, newest last; calls that may change state take priority over read-only calls regardless of age (${tail}):`,
      ...recent.map(droppedCallLine)].join("\n");
  }
  const head = total === 1
    ? "1 earlier tool output was dropped. Its call:"
    : older > 0
      ? `${total} earlier tool outputs were dropped. The ${recent.length} most recent calls, newest last (${older} older ${older === 1 ? "call" : "calls"} not listed):`
      : `${total} earlier tool outputs were dropped. Their calls, newest last:`;
  return [head, ...recent.map(droppedCallLine)].join("\n");
}

/** Bounded fork handoff record; undefined when the plan carries none. */
export function renderHandoffRecord(handoff, { budgetTokens }) {
  if (typeof handoff !== "string" || !handoff.trim()) return undefined;
  return {
    heading: "## Handoff record (written by the background compaction fork; messages after this summary are newer and supersede it)",
    text: clip(handoff.trim(), budgetTokens),
  };
}

// The scope matches the planner prompt: a mutating call must not be rerun to
// recover its output; rerunning it for a new purpose stays allowed.
export const DROPPED_HEADING = "## Dropped tool results";
export const DROPPED_GUIDANCE = "These calls already ran; their effects persist. To see a result again, use a read-only call. Don't rerun a mutating call to recover its output.";

/**
 * Section order: working state, handoff record, kept outputs, conversation
 * record, dropped calls. `droppedText` is the rendered dropped section body;
 * the section is omitted when it is empty.
 */
export function assembleSummary({ planSummary, handoffRecord, rarebit, keptText, droppedText, mode }) {
  const parts = [
    "## Working-state summary (written by you just before compaction)",
    planSummary.trim() || "(no summary provided)",
    ...(handoffRecord ? [handoffRecord.heading, handoffRecord.text] : []),
  ];
  if (mode === "keepset") {
    parts.push(
      "## Tool results you chose to keep (verbatim, captured before compaction — files may have changed since)",
      keptText || "(none kept)",
    );
  }
  parts.push(
    "## Conversation record (user messages and assistant prose)",
    rarebit.text || "(none)",
  );
  if (droppedText) {
    parts.push(`${DROPPED_HEADING}\n${DROPPED_GUIDANCE}`, droppedText);
  }
  return parts.join("\n\n");
}
