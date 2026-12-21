// Turn an agent's compaction plan into the compaction summary text and details.
// Foreground and background planning share this assembly path.

import { estimateTokens } from "./manifest.mjs";
import { assembleSummary, renderHandoffRecord, renderKeptRounds, renderRarebitRecord, renderRecentDropped, resolveKeep } from "./assemble.mjs";

export const PLAN_TOOL = "compaction_plan";

/**
 * @param {{summary: string, keep: string[], handoff?: string}} plan
 * @param {object[]} rounds manifest rounds the plan's labels refer to
 * @param {object[]} branchEntries entries the conversation record covers
 * @param {object} options keepset options (mode, budgets)
 * @returns {{summary: string, details: object, view: object}} view is the human projection of the plan
 */
export function applyPlan({ plan, rounds, branchEntries, options }) {
  const { kept, unknown, overBudget, tokens: keptTokens } = resolveKeep(
    rounds,
    options.mode === "keepset" ? plan.keep : [],
    { budgetTokens: options.keepBudgetTokens, perItemTokens: options.perItemTokens },
  );
  const keptSet = new Set(kept.map((round) => round.label));
  const dropped = rounds.filter((round) => !keptSet.has(round.label) && round.name !== PLAN_TOOL);
  const rarebit = renderRarebitRecord(branchEntries, {
    budgetTokens: options.rarebitBudgetTokens,
  });
  const handoffRecord = renderHandoffRecord(plan.handoff, {
    budgetTokens: options.handoffBudgetTokens,
  });
  const summary = assembleSummary({
    planSummary: plan.summary,
    handoffRecord,
    rarebit,
    keptText: renderKeptRounds(kept, options),
    droppedText: renderRecentDropped(dropped),
    mode: options.mode,
  });
  return {
    summary,
    view: {
      method: options.mode,
      summary: plan.summary,
      // The installed (clipped) handoff record, so the human sees what the model sees.
      ...(handoffRecord ? { handoff: handoffRecord.text } : {}),
      kept: kept.map((round) => ({ label: round.label, name: round.name, tokens: Math.min(round.tokens, options.perItemTokens),
        ...(round.tokens > options.perItemTokens ? { cut: true } : {}) })),
      dropped: dropped.length,
      unknown,
      overBudget,
      summaryTokens: estimateTokens(summary),
    },
    details: {
      mode: options.mode,
      requested: plan.keep,
      kept: [...keptSet],
      unknown,
      overBudget,
      keptTokens,
      rarebitTokens: rarebit.tokens,
      rarebitCount: rarebit.count,
      planSummaryTokens: estimateTokens(plan.summary),
      ...(handoffRecord ? { handoffTokens: estimateTokens(handoffRecord.text) } : {}),
      summaryTokens: estimateTokens(summary),
      rounds: rounds.length,
    },
  };
}
