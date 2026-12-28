// The switch of the automatic retry, kept by the server for all sessions. On until the owner turns it off.
import { allow, bool, constant, deny, type FacetHost, int, method, obj, type PiRoamPrincipal } from "@earendil-works/pi-roam/v1";
import { admitOwner } from "@earendil-works/pi-roam/v1/server";
import { ampiPlugin } from "../plugin.ts";
import { RetryControl, RetrySwitch } from "./contract.ts";

const key = { id: 1 };
const Rows = ampiPlugin.table("retry-switch", { version: 1, key: ["id"], columns: { id: int(), on: bool() } });
const Store = ampiPlugin.local("retry-switch-store", { version: 1, params: {}, members: { on: bool(), turn: method(obj({ on: bool() })) } });

export function installRetryServer(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(Store, (_params, self) => {
		const table = self.table(Rows);
		const cache = self.cache(table, { columns: ["id", "on"] });
		const changes = self.writable(0);
		self.subscribeCommit(() => changes.set(changes.value + 1));
		return {
			on: self.derive([changes], () => cache.get(key)?.on ?? true),
			turn: ({ on }, ctx) => self.tx(async (tx) => { tx.put(table, { ...key, on }); return null; }, ctx),
		};
	});
	host.serve(RetrySwitch, (_params, _principal, _admitted, self) => ({ on: self.get(Store, {}).on }), {
		admit: (_params, principal) => constant(principal.kind === "worker" || principal.kind === "person" ? allow({}) : deny("People and workers only.")),
	});
	host.serve(RetryControl, (_params, _principal, _admitted, self) => ({ turn: self.get(Store, {}).turn }), { admit: admitOwner });
}
