import { CodingApp } from "@earendil-works/pi-roam/v1/coding";
import { conversationKey } from "@earendil-works/pi-roam/v1/harness";
import { useLinks } from "@earendil-works/pi-roam/v1/web";
import type { EvidenceSource } from "../evidence/projection.ts";

/** Open the committed entry where it was written, even if the selected conversation inherited it. */
export function useOpenSource() {
	const links = useLinks();
	return ({ session, origin, entry }: EvidenceSource) => {
		// Pi Roam docs/apps.md, “Searching sessions and messages”: Coding's public address piece.
		links.open(
			{ kind: "workspace", workspace: session },
			{ kind: "app", app: CodingApp, piece: ["~c", conversationKey(origin), "~entry", String(entry)] },
		);
	};
}
