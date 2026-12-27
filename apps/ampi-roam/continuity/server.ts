// Only an owner may opt in. Native configuration still checks the person's Configure grant.
import {
	allow,
	checkValue,
	constant,
	type Ctx,
	deny,
	type FacetHost,
	forbidden,
	type Host,
	type PiRoamPrincipal,
} from "@earendil-works/pi-roam/v1";
import { admitOwner, People, ServerRuntime } from "@earendil-works/pi-roam/v1/server";
import {
	BudgetControl,
	BudgetMove,
	BudgetWriter,
	Change,
	type Stored,
} from "./contract.ts";
import { compile, leftModel } from "./compile.ts";
import { DefaultStore, installDefault } from "./default-server.ts";
import { apply } from "./apply.ts";
export function installBudgetServer(host: FacetHost<PiRoamPrincipal>) {
	installDefault(host);
	const running = new Set<string>();
	/** One change at a time per conversation, with the caller's own authority. No `next`: remove, or `mode`. */
	async function change(runtime: Host<PiRoamPrincipal>, { session, conversation, revision, next, mode }: Change, ctx: Ctx<PiRoamPrincipal>) {
		const refusal = (message: string) => ({ ok: false, message });
		const key = JSON.stringify([session, conversation]);
		if (running.has(key)) return refusal("A budget change is in progress. Check the applied settings.");
		running.add(key);
		try {
			return await runtime.root(async (root) => {
				const worker = await root.get(BudgetWriter, { session, conversation });
				let previous = await worker.read({}, root);
				if (previous.revision !== revision) return refusal("Settings changed. Review them again.");
				const target = previous.target;
				if (
					next &&
					(!target ||
						target.provider !== next.provider ||
						target.model !== next.model ||
						target.capacity !== next.capacity ||
						target.reserve !== next.reserve)
				)
					return refusal("The model or policy changed. Review the current settings.");
				const budget = next ? compile(target!, next, revision + 1) : null;
				const port = {
					read: async () => previous,
					save: async (state: Stored) => {
						if (!(await worker.save({ expected: previous, state }, root))) throw new Error("Budget revision changed");
						previous = state;
					},
				};
				const result = await apply(runtime, session, conversation, revision, budget, port, ctx, mode);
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
			return refusal("Could not confirm the change. Check the active policy and Configure access.");
		} finally {
			running.delete(key);
		}
	}
	host.serve(
		BudgetControl,
		(_, p, __, self) => {
			const server = self.registry(ServerRuntime);
			const defaults = self.get(DefaultStore, {});
			return {
				setDefault: (change, ctx) => defaults.save(change, ctx),
				apply: async (input, ctx) =>
					p.kind !== "person" || checkValue(Change, input) !== undefined
						? { ok: false, message: "Invalid budget." }
						: change(server.value.host, input, ctx),
			};
		},
		{ admit: admitOwner },
	);
	// The owner chose the budget for the session, not for a model. The worker names only a conversation of its own; the
	// numbers come from the saved choice, and the write has the machine owner's authority, asked anew each time.
	host.serve(
		BudgetMove,
		(_, p, __, self) => {
			if (p.kind !== "worker") throw forbidden("Workers only.");
			const { session } = p;
			const server = self.registry(ServerRuntime);
			return {
				move: async ({ conversation }, ctx) => {
					const runtime = server.value.host;
					const { budget, revision, phase, target } = await runtime.root(async (root) =>
						(await root.get(BudgetWriter, { session, conversation })).read({}, root), ctx, { principal: { kind: "server" } });
					if (phase !== "active" || !budget || !target || !leftModel(budget, target)) return false;
					const { provider, model, capacity, reserve } = target;
					const { working, percent } = budget;
					const next = { provider, model, capacity, reserve, working, percent };
					const { person, name } = await runtime.root(async (root) => (await root.get(People, {})).owner({}, root), ctx);
					const principal = { kind: "person", person, name } as const;
					return runtime.root(async (root) => (await change(runtime, { session, conversation, revision, next }, root)).ok, ctx, { principal });
				},
			};
		},
		{ admit: (_, p) => constant(p.kind === "worker" ? allow({}) : deny("Workers only.")) },
	);
}
