// Only an owner may opt in. Native configuration still checks the person's Configure grant.
import {
	checkValue,
	type FacetHost,
	type P4Principal,
} from "@earendil-works/p4/v1";
import { admitOwner, ServerRuntime } from "@earendil-works/p4/v1/server";
import {
	BudgetControl,
	BudgetWriter,
	Change,
	type Stored,
} from "./contract.ts";
import { compile } from "./compile.ts";
import { DefaultStore, installDefault } from "./default-server.ts";
import { apply } from "./apply.ts";
export function installBudgetServer(host: FacetHost<P4Principal>) {
	installDefault(host);
	const running = new Set<string>();
	host.serve(
		BudgetControl,
		(_, p, __, self) => {
			const server = self.registry(ServerRuntime);
			const defaults = self.get(DefaultStore, {});
			return {
				setDefault: (change, ctx) => defaults.save(change, ctx),
				apply: async (input, ctx) => {
					const refusal = (message: string) => ({ ok: false, message });
					if (p.kind !== "person" || checkValue(Change, input) !== undefined)
						return refusal("Invalid budget.");
					const { session, conversation, revision, next } = input;
					const key = JSON.stringify([session, conversation]);
					if (running.has(key))
						return refusal(
							"A budget change is in progress. Check the applied settings.",
						);
					running.add(key);
					try {
						const runtime = server.value.host;
						return await runtime.root(async (root) => {
							const worker = await root.get(BudgetWriter, {
								session,
								conversation,
							});
							let previous = await worker.read({}, root);
							if (previous.revision !== revision)
								return refusal("Settings changed. Review them again.");
							const target = previous.target;
							if (
								next &&
								(!target ||
									target.provider !== next.provider ||
									target.model !== next.model ||
									target.capacity !== next.capacity ||
									target.reserve !== next.reserve)
							)
								return refusal(
									"The model or policy changed. Review the current settings.",
								);
							const budget = next ? compile(target!, next, revision + 1) : null;
							const result = await apply(
								runtime,
								session,
								conversation,
								revision,
								budget,
								{
									read: async () => previous,
									save: async (state: Stored) => {
										if (
											!(await worker.save({ expected: previous, state }, root))
										)
											throw new Error("Budget revision changed");
										previous = state;
									},
								},
								ctx,
								input.mode,
							);
							const ok = result.phase === (next ? "active" : "off");
							return {
								ok,
								message:
									result.cause ??
									(ok
										? next
											? "Saved. Check the active threshold below."
											: "Previous threshold restored."
										: "Check the active policy before retrying."),
							};
						}, ctx);
					} catch {
						return refusal(
							"Could not confirm the change. Check the active policy and Configure access.",
						);
					} finally {
						running.delete(key);
					}
				},
			};
		},
		{ admit: admitOwner },
	);
}
