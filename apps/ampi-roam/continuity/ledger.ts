// Worker-owned intent, one current owner per conversation. A revision pins its provider thing and model.
// Never persist a live target.
import { isDeepStrictEqual } from "node:util";
import {
	json,
	str,
	type PiRoamPrincipal,
	type Static,
	type StoreSelf,
} from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { ampiPlugin } from "../plugin.ts";
import { Receipt, type Stored } from "./contract.ts";
import { Rows } from "./saved.ts";

const empty: Stored = { phase: "off", revision: 0 };

/** Each conversation's last compaction turn. */
const Receipts = ampiPlugin.table("compaction-turn", {
	version: 1,
	key: ["conversation"],
	columns: { conversation: str<ConversationKey>(), record: json(Receipt, { version: 1 }) },
});

function intent({ target: _, ...state }: Stored): Stored {
	// Chord can round-trip absent fields as omitted rather than explicitly undefined.
	return JSON.parse(JSON.stringify(state));
}

export function transition(current: Stored, expected: Stored, state: Stored): Stored | undefined {
	if (!isDeepStrictEqual(intent(current), intent(expected))) return;
	const next = intent(state);
	// Only a move to another model goes from active to active: its old record stood until Pi Roam confirmed the new setting.
	const moved = current.phase === "active" && current.budget?.model !== next.budget?.model;
	if (next.revision === current.revision + 1 && (next.phase !== "active" || moved)) return next;
	if (next.revision === current.revision && current.phase === "pending" && next.phase !== "pending") return next;
	return;
}

export function ledger(self: StoreSelf<PiRoamPrincipal>) {
	const table = self.table(Rows);
	const cache = self.cache(table, { columns: ["conversation", "record"] });
	return {
		read: (conversation: ConversationKey): Stored => cache.get({ conversation })?.record ?? empty,
		keys: () => Array.from(cache.rows(), (r) => r.conversation),
		subscribe: (notify: () => void) => cache.subscribe(notify),
		change(conversation: ConversationKey, change: (state: Stored) => Stored | undefined, ctx: Parameters<typeof table.get>[1]) {
			return self.tx(async (tx) => {
				const next = change((await tx.get(table, { conversation }))?.record ?? empty);
				if (!next) return false;
				tx.put(table, { conversation, record: next });
				return true;
			}, ctx);
		},
	};
}

export function receipts(self: StoreSelf<PiRoamPrincipal>) {
	const table = self.table(Receipts);
	const cache = self.cache(table, { columns: ["conversation", "record"] });
	return {
		read: (conversation: ConversationKey) => cache.get({ conversation })?.record,
		subscribe: (notify: () => void) => cache.subscribe(notify),
		save: (conversation: ConversationKey, last: Static<typeof Receipt>, ctx: Parameters<typeof table.get>[1]) =>
			self.tx(async (tx) => tx.put(table, { conversation, record: last }), ctx),
	};
}
