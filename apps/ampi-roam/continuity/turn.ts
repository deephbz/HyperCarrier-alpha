// Compaction as one more agentic turn: a fork of the live conversation gets PROMPT as its next message, and its answer
// is the summary. The fork has the same model, thinking, tools and history, and Pi Roam runs it as any other turn.
// Pi Roam also keeps when to compact, the cut, the placement and its own summarizer. Governed by README.md.
import type { Context } from "@earendil-works/pi-roam/v1";
import {
	CompactionTask,
	type ContextView,
	type Conversation,
	type ConversationId,
	defineExtension,
	type EntryId,
	hook,
	LiveDoc,
	ProviderDoc,
	UsageDoc,
} from "@earendil-works/pi-roam/v1/worker";
import { PROMPT } from "./prompt.ts";
import type { Receipt } from "./types.ts";

export type Port = {
	conversation(id: ConversationId, ctx: Context): Promise<Conversation | undefined>;
	/** Keep the outcome for the panel. */
	report(id: ConversationId, receipt: Receipt, ctx: Context): Promise<void>;
};

/** The newest entry; or, while a tool still runs, the newest one before its call, which has no result to show yet. */
export function forkPoint({ entries, contributions, messages }: ContextView): EntryId {
	const committed = new Set(contributions.flat());
	const last = contributions.findLastIndex((part) => part.some((m) => m.role === "assistant"));
	const call = contributions[last]?.find((m) => m.role === "assistant");
	const waiting = call && messages.slice(messages.indexOf(call)).some((m) => !committed.has(m));
	// The head marker comes first in the view, with a higher id than the entries that it kept.
	return Math.max(...entries.slice(0, waiting ? last : undefined).map((e) => e.id)) as EntryId;
}

export function turnCompaction(port: Port) {
	return defineExtension({
		name: "hc-turn-compaction",
		hooks: [
			hook(CompactionTask, {
				async beforeCompact(cut, api, ctx) {
					const id = api.conversationId;
					const live = await api.snapshot(LiveDoc, id, ctx);
					const blocking = live?.compactions?.find((c) => c.taskId === api.taskId)?.blocking;
					// Pi Roam starts a background compaction at every request past the threshold. After one failed, do not
					// pay again each time: wait for a manual or blocking one, which clears the failure.
					if (cut.reason === "threshold" && !blocking && live?.compactionFailure) return { kind: "decline" };

					const conversation = await port.conversation(id, ctx);
					if (!conversation) throw new Error("Turn compaction: the conversation is not open");
					// Remembered with the task, so a restart continues the same turn. After a restart Pi Roam may choose a
					// later cut; a fork made for an earlier one has not seen everything that this summary replaces.
					const memo = `hc.turn.${cut.firstKept}`;
					let turn = await api.memo<ConversationId>(memo, ctx);
					if (turn === undefined) {
						const provider = await api.snapshot(ProviderDoc, id, ctx);
						const fork = await conversation.fork(forkPoint(await conversation.context(ctx)), {
							ownership: { kind: "task", taskId: api.taskId },
							agent: { compaction: { enabled: false } },
							// The same prompt cache key as the live conversation.
							init: async (tx, child) => {
								if (provider) (await tx.doc(ProviderDoc, child)).sessionId = provider.sessionId;
							},
						}, ctx);
						turn = await api.memo(memo, fork.id, ctx);
					}
					const fork = (await port.conversation(turn, ctx))!;
					const content = cut.instructions ? `${PROMPT}\n\nAdditional focus: ${cut.instructions}` : PROMPT;
					const input = await fork.submit({ type: "input", content, requestId: "compaction" }, ctx);
					const settled = await input.wait(ctx);

					const receipt: Receipt = { prompt: 0, cacheRead: 0, cost: 0 };
					const usage = await api.snapshot(UsageDoc, turn, ctx);
					for (const { input, cacheRead, cacheWrite, cost } of Object.values(usage?.models ?? {})) {
						receipt.prompt += input + cacheRead + cacheWrite;
						receipt.cacheRead += cacheRead;
						receipt.cost += cost.total;
					}
					const answer = settled.answer;
					const [entry] = answer === undefined ? []
						: (await fork.entries({ minEntryId: answer, maxEntryId: answer }, 1, undefined, ctx)).items;
					const summary = entry?.model
						?.flatMap((m) => (m.role === "assistant" ? m.content : []))
						.flatMap((part) => (part.type === "text" ? [part.text] : []))
						.join("\n")
						.trim();
					await port.report(id, { ...receipt, ...(!summary && { failed: true }) }, ctx);
					// Pi Roam reports a throw and runs its own summarizer.
					if (!summary) throw new Error(`Turn compaction gave no summary: ${JSON.stringify(settled.detail ?? settled.reason ?? "empty answer")}`);
					return { kind: "summary", summary };
				},
			}),
		],
	});
}
