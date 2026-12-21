// K2.I8 enforcement. Durable re-checks the threshold before every generation, so a latched conversation
// would start a new compaction each time. The guard declines background threshold tasks before the
// engine sees them: no planner request and no native summary. Blocking and overflow compactions stay
// native safety. Durable's enabled flag is never touched.
import {
	type CompactionHooks,
	CompactionTask,
	type Extension,
	hook,
	LiveDoc,
	type LiveState,
} from "@earendil-works/p4/v1/worker";
import type { Latch } from "./ledger.ts";

const decline = { kind: "decline" } as const;

export function withLatch(engine: Extension, read: (conversationId: number) => Latch | undefined): Extension {
	const beforeCompact: CompactionHooks["beforeCompact"] = async (cut, api, ctx) => {
		if (cut.reason !== "threshold") return undefined;
		const latch = read(api.conversationId);
		if (!latch || latch.task === api.taskId) return undefined;
		try {
			const live = await api.snapshot(LiveDoc, api.conversationId, ctx);
			const status = live?.compactions?.find((s) => s.taskId === api.taskId);
			// Above capacity minus reserve: the engine sees no budget, so native compaction runs.
			if (status?.blocking === true) return undefined;
		} catch {
			/* Unknown: fail closed */
		}
		return decline;
	};
	return { ...engine, hooks: [hook(CompactionTask, { beforeCompact }), ...(engine.hooks ?? [])] };
}

/** The compaction tasks pi.live lists as running. */
export function running(live: LiveState | undefined): Set<number> {
	return new Set((live?.compactions ?? []).map((s) => s.taskId as number));
}

/**
 * A compaction that was running and now fails. An old failure that pi.live still shows after a restart or
 * re-arm is never new evidence: its task is not in `previous`.
 */
export function failedTask(
	previous: ReadonlySet<number>,
	live: LiveState | undefined,
): { task: number; trigger: string } | undefined {
	const failure = live?.compactionFailure;
	if (!failure) return;
	const task = failure.taskId as number;
	if (!previous.has(task) || running(live).has(task)) return;
	return { task, trigger: failure.trigger };
}
