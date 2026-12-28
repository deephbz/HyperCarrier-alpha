// What Pi Roam keeps of each Grounds: the two maps the page follows, changed by their few changed keys, and one card for
// the list. It checks no caller: the kind does.
import { eq, type FacetHost, json, type JsonValue, keyed, map, method, obj, type PiRoamPrincipal, queries, query, type Schema, str, unknown } from "@earendil-works/pi-roam/v1";
import { GroundsCard } from "./contract.ts";
import { same } from "./core/step.ts";
import { groundsPlugin } from "./plugin.ts";

const Records = map(unknown() as Schema<JsonValue>);
export const GroundsStore = groundsPlugin.local("store", {
	version: 1,
	params: {},
	members: {
		facts: keyed(Records),
		hand: keyed(Records),
		cards: queries(GroundsCard, { all: obj({}) }),
		/** Brings a Grounds to these maps, whole, in one commit. A map with another `erased` leaves no older version stored. */
		write: method(obj({ grounds: str(), facts: Records, hand: Records, card: GroundsCard })),
		/** Removes everything of a Grounds. Safe to repeat. */
		clear: method(obj({ grounds: str() })),
	},
});

/** The bare key an erasing raises: the commit that touches it stores the map anew and drops its older versions. */
export const ERASED = "erased";
const options = {
	schema: Records, version: 1, keyed: true, persist: true, initial: (): Record<string, JsonValue> => ({}),
	checkpointWhen: (_value: unknown, ops: readonly unknown[], info: { readonly deltasSinceBase: number }) =>
		info.deltasSinceBase >= 64 || ops.some((op) => Array.isArray(op) && Array.isArray(op[1]) && op[1][0] === ERASED),
} as const;
const Facts = groundsPlugin.document("facts", options);
const Hand = groundsPlugin.document("hand", options);
const Cards = groundsPlugin.table("cards", { version: 1, columns: { grounds: str(), card: json(GroundsCard, { version: 1 }) }, key: ["grounds"] });

/** Changes only the keys that differ: those alone travel to the page. */
function brought(draft: Record<string, JsonValue>, whole: Record<string, JsonValue>): void {
	for (const key of Object.keys(draft)) if (!Object.hasOwn(whole, key)) delete draft[key];
	for (const [key, value] of Object.entries(whole)) if (!same(draft[key], value)) draft[key] = value;
}

export function serveStore(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(GroundsStore, (_params, self) => {
		const facts = self.document(Facts), hand = self.document(Hand), cards = self.table(Cards);
		return {
			facts, hand,
			cards: self.queries(cards, { map: ({ card }) => card, reads: ["card"] }, { all: (_params: Record<never, never>) => query(Cards).orderBy((row) => row.grounds) }),
			write: ({ grounds, card, ...next }, ctx) =>
				self.tx(async (tx) => {
					brought(await tx.draft(facts, grounds), next.facts);
					brought(await tx.draft(hand, grounds), next.hand);
					tx.put(cards, { grounds, card });
					return null;
				}, ctx),
			clear: ({ grounds }, ctx) =>
				self.tx(async (tx) => {
					await tx.retire(facts, grounds);
					await tx.retire(hand, grounds);
					tx.deleteWhere(cards, (row) => eq(row.grounds, grounds));
					return null;
				}, ctx),
		};
	});
}
