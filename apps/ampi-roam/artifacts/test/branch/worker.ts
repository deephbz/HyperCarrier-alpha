// Only the disposable test server can create a destination. No model call or subagent.
import { allow, constant, defineFacet, deny, until } from "@earendil-works/pi-roam/v1";
import { conversationKey } from "@earendil-works/pi-roam/v1/harness";
import { SessionHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import { Branch } from "./contract.ts";
export default defineFacet((host) => {
	host.serve(
		Branch,
		(_params, _caller, _admitted, self) => {
			const open = self.registry(SessionHarness);
			return {
				create: async (_, ctx) => {
					const harness = await until(open, (value) => value !== undefined, ctx);
					const branch = await harness!.durable.createConversation({ ownership: { kind: "ownerless" } }, ctx);
					return conversationKey(branch.id);
				},
			};
		},
		{ admit: (_, principal) => constant(principal.kind === "server" ? allow({}) : deny("test server only")) },
	);
});
