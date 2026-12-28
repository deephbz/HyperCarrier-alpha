// The report on a session's worker: served to people who may read the session, and to agents as one tool. Both call
// the same function, so they always agree.
import {
	agentTool, constant, type Context, contribute, deny, type FacetHost, type PiRoamPrincipal, reportError, type RegistryValue, until, type Watchable,
} from "@earendil-works/pi-roam/v1";
import { conversationKey } from "@earendil-works/pi-roam/v1/harness";
import { admitBySessionAccess, chord, defineExtension, WorkerRuntime } from "@earendil-works/pi-roam/v1/worker";
import { answered, defineTool, HarnessPlugins, type OpenHarness, SessionHarness, SessionSettings } from "@earendil-works/pi-roam/v1/worker/harness";
import type { committedReads } from "../compact/worker.ts";
import type { Inspect } from "../continuity/authority.ts";
import { ampiPlugin } from "../plugin.ts";
import { ReachAgent } from "../reach/contract.ts";
import { RetrySwitch } from "../retry/contract.ts";
import { speaker } from "../swarm/worker.ts";
import { Diagnostics, type Refused, ToolInput, ToolResult } from "./contract.ts";
import { diagnose, type Source, summaryOf } from "./report.ts";

type Parts = { facts: ReturnType<typeof committedReads>; inspect: Inspect };
/** The least time between two notices that the session changed. */
const NOTICE_MS = 2000;

export function installDiagnostics(host: FacetHost<PiRoamPrincipal>, parts: Parts): void {
	const source = async (harness: RegistryValue<OpenHarness | undefined>, settings: RegistryValue<SessionSettings | undefined | null>, on: Watchable<boolean>, ctx: Context): Promise<Source> => {
		const known = await until(settings, (value) => value !== undefined && value !== null, ctx);
		if (!known?.known) throw new Error("This session has ended.");
		return { durable: (await until(harness, (value) => value !== undefined, ctx))!.durable, settings: known, now: Date.now(), retries: await until(on, (value) => value !== undefined, ctx), ...parts };
	};
	const admit = admitBySessionAccess(Diagnostics);
	host.serve(Diagnostics, (_params, _principal, _admitted, self) => {
		const harness = self.registry(SessionHarness);
		const settings = self.registry(SessionSettings);
		const { on } = self.get(RetrySwitch, {});
		const revision = self.writable(0);
		self.onLive(async (ctx) => {
			let detach: (() => void) | undefined;
			let due: ReturnType<typeof setTimeout> | undefined;
			const changed = () => {
				due ??= setTimeout(() => {
					due = undefined;
					if (!ctx.abortSignal?.aborted) revision.set(revision.value + 1);
				}, NOTICE_MS);
			};
			const attach = () => {
				detach?.();
				const open = harness.value;
				if (!open || open.closing) return;
				const observer = open.durable.observeCommits({ advance: changed, end() {} });
				detach = () => observer.detach();
				changed();
			};
			ctx.abortSignal?.addEventListener("abort", () => { detach?.(); clearTimeout(due); }, { once: true });
			const watch = await harness.watch(ctx);
			if (ctx.abortSignal?.aborted) return;
			watch.start(async () => attach());
			attach();
		});
		self.on(on, () => revision.set(revision.value + 1));
		return {
			revision: () => self.derive([revision], ([value]) => value),
			report: async (ask, ctx) => diagnose(await source(harness, settings, on, ctx), ask, ctx),
			summary: async (which, ctx) => summaryOf(await source(harness, settings, on, ctx), which, ctx),
		};
	}, {
		admit: (params, principal, self) => principal.kind === "person" && params.session === self.registry(WorkerRuntime).value.session
			? admit(params, principal, self) : constant(deny("Diagnostics: only people who may read this session")),
	});

	contribute(host, ampiPlugin.id("diagnostics-agent"), (self) => {
		const harness = self.registry(SessionHarness);
		const settings = self.registry(SessionSettings);
		const { on } = self.get(RetrySwitch, {});
		const session = self.registry(WorkerRuntime).value.session;
		const refuse = (code: string, reason: string): Refused => ({ status: "refused", code, reason });
		self.contribute(HarnessPlugins, [defineExtension({
			name: ampiPlugin.id("diagnostics"),
			namespace: { name: "hc__ampi__diagnostics", description: "Whether compaction and the team work, in this session or another: is anything stuck or failed, why, and what to do." },
			tools: [defineTool({
				name: agentTool("hc.ampi.diagnostics", "read"), replay: "safe",
				description: "Is compaction working, and is the team stuck? Reads your session's state, or another's: a verdict for each, the problems with what to do about them, the size at which compaction starts, past compactions with their size before and after, cost and writer, and every agent and unfinished row. Use it to find out why something stopped or to check on a session. To take or finish work use the swarm's own read and write; to read what was said use reach. A field that is missing is unknown. It changes nothing. A subagent sees itself and its own swarm.",
				parameters: ToolInput, structuredOutputSchema: ToolResult,
				execute: async (input, api, context) => {
					if (input.session !== undefined && input.session !== session)
						return answered(await chord(async (ctx) =>
							(await ctx.get(ReachAgent, {})).diagnose({ input, caller: conversationKey(api.conversationId) }, ctx), context));
					try {
						const all = await source(harness, settings, on, context);
						const { key } = await speaker(harness, api.conversationId, all.settings, context);
						const own = all.settings.conversations.get(key);
						if (key !== all.settings.main && (!own?.name || own.archived))
							return answered(refuse("caller", "only the main agent and its live subagents read diagnostics"));
						const mine = key === all.settings.main ? all : { ...all, only: { key, name: own!.name! } };
						if (input.compaction !== undefined)
							return answered(await summaryOf(mine, { conversation: input.conversation ?? key, id: input.compaction }, context));
						if (mine.only && input.conversation !== undefined && input.conversation !== key)
							return answered(refuse("conversation", "a subagent reads its own compactions only; ask main about others"));
						return answered(await diagnose(mine, input, context));
					} catch (error) {
						if (context.abortSignal?.aborted) throw error;
						reportError("AmPi diagnostics: reading the session", error, context);
						return answered(refuse("failed", "the session could not be read; try again"));
					}
				},
			})],
		})]);
	});
}
