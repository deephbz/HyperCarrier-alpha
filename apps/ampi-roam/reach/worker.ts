// The reach tools of every registered conversation, and the admission probe the server asks before it reports a
// retried send. The tool supplies only the calling conversation; the worker principal is the calling session.
import { agentTool, allow, constant, deny, type FacetHost, obj, type PiRoamPrincipal, until } from "@earendil-works/pi-roam/v1";
import { conversationId, conversationKey } from "@earendil-works/pi-roam/v1/harness";
import { chord, defineExtension } from "@earendil-works/pi-roam/v1/worker";
import { answered, defineTool, SessionHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import { ampiPlugin } from "../plugin.ts";
import { ReachAgent, ReachProbe, ReadInput, ReadResult, SendInput, SendResult, SessionsResult } from "./contract.ts";

export const reachExtension = defineExtension({
	name: ampiPlugin.id("reach"),
	namespace: { name: "hc__ampi__reach", description: "Other sessions of this Pi and their subagents: list them, read what was said and done there, send a message." },
	tools: [
		defineTool({
			name: agentTool("hc.ampi.reach", "sessions"), replay: "safe",
			description: "List the other sessions you can reach: id, name, project path, folder, activity, main conversation and its registered subagents (as workers). Sessions without a model, archived ones and your own are left out. A refusal comes back as {status:\"refused\", code, reason}.",
			parameters: obj({}), structuredOutputSchema: SessionsResult,
			execute: async (_, api, context) => answered(await chord(async ctx =>
				(await ctx.get(ReachAgent, {})).sessions({ caller: conversationKey(api.conversationId) }, ctx), context)),
		}),
		defineTool({
			name: agentTool("hc.ampi.reach", "read"), replay: "safe",
			description: "Read one bounded page of another session's committed entries, oldest first. view rarebit: what people, other agents (role agent) and the agent said; log: every entry; tools: tool calls and results with the error flag. conversation defaults to the target's main. Each row cites entry and origin. Rows never exceed limit. Text is clipped with a visible mark and clipped:true; a small limit reads more of each row. When more is true pass the returned before (and calls, when present) to read older entries; truncated means the byte cap ended the page early. Reading never changes the target.",
			parameters: ReadInput, structuredOutputSchema: ReadResult,
			execute: async (input, api, context) => answered(await chord(async ctx =>
				(await ctx.get(ReachAgent, {})).read({ ...input, caller: conversationKey(api.conversationId) }, ctx), context)),
		}),
		defineTool({
			name: agentTool("hc.ampi.reach", "send"), replay: "safe",
			description: "Place one message from you in another session's conversation (default: its main). It arrives attributed to your session and conversation; the recipient replies with this same tool. Choose a new requestId per message and reuse the SAME requestId with the same content to retry: it is placed at most once. accepted means placed, not read or done. uncertain means placement is unknown: retry the same requestId or read the target, never send a replacement. whenBusy steer reaches a working agent at its next step; followUp waits for its run to end. At most 30 sends per 10 minutes to one session; a refusal says why.",
			parameters: SendInput, structuredOutputSchema: SendResult,
			execute: async (input, api, context) => answered(await chord(async ctx =>
				(await ctx.get(ReachAgent, {})).send({ ...input, caller: conversationKey(api.conversationId) }, ctx), context)),
		}),
	],
});

/** Serves the probe on a session's worker. SessionInputs scopes request ids to their author (pi.harness/inputs.ts). */
export function installReachWorker(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(ReachProbe, (_params, _principal, _admitted, self) => {
		const harness = self.registry(SessionHarness);
		return {
			admitted: async ({ conversation, source, requestId }, ctx) => {
				const id = conversationId(conversation);
				if (!Number.isSafeInteger(id) || conversationKey(id) !== conversation) return false;
				const open = (await until(harness, value => value !== undefined, ctx))!;
				const record = await open.durable.commit(tx => tx.submissionByRequest(id, `inputs:agent:${source}:${requestId}`), ctx);
				return record?.type === "input";
			},
		};
	}, { admit: (_, principal) => constant(principal.kind === "server" ? allow({}) : deny("AmPi reach: server only")) });
}
