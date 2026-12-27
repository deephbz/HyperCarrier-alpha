// One server-owned default. Only the owner control and the server user's own command can change it.
import {
	allow, bool, checkValue, constant, contribute, deny, type FacetHost, int, method, obj, type PiRoamPrincipal,
} from "@earendil-works/pi-roam/v1";
import { ServerCommands } from "@earendil-works/pi-roam/v1/server";
import { ampiPlugin } from "../plugin.ts";
import { BudgetDefault, DefaultValue } from "./contract.ts";

const key = { id: 1 };
const Rows = ampiPlugin.table("budget-default", {
	version: 1, key: ["id"], columns: { id: int(), revision: int(), working: int() },
});
export const DefaultStore = ampiPlugin.local("budget-default-store", {
	version: 1, params: {}, members: { current: DefaultValue, save: method(DefaultValue, bool()) },
});

export function installDefault(host: FacetHost<PiRoamPrincipal>) {
	host.serve(DefaultStore, (_, self) => {
		const table = self.table(Rows);
		const cache = self.cache(table, { columns: ["id", "revision", "working"] });
		const changes = self.writable(0);
		self.subscribeCommit(() => changes.set(changes.value + 1));
		return {
			current: self.derive([changes], () => {
				const row = cache.get(key);
				return { working: row?.working ?? 0, revision: row?.revision ?? 0 };
			}),
			save: ({ revision, working }, ctx) => self.tx(async tx => {
				const old = await tx.get(table, key);
				if ((old?.revision ?? 0) !== revision) return false;
				if ((old?.working ?? 0) !== working) tx.put(table, { ...key, revision: revision + 1, working });
				return true;
			}, ctx),
		};
	});
	host.serve(BudgetDefault, (_, _principal, _admitted, self) => {
		const store = self.get(DefaultStore, {});
		return { current: store.current };
	}, { admit: (_, p) => constant(p.kind === "worker" ? allow({}) : deny("Workers only.")) });
	contribute(host, ampiPlugin.id("budget-command"), self => {
		const store = self.get(DefaultStore, {});
		self.contribute(ServerCommands, {
			name: "ampi-budget-default",
			async run(ctx, args) {
				const { revision } = store.current.value;
				const change = { revision, working: args };
				if (args !== undefined && (checkValue(DefaultValue, change) !== undefined ||
					!await store.save(change as DefaultValue, ctx))) return { ok: false };
				return { ok: true, ...store.current.value };
			},
		});
	});
}
