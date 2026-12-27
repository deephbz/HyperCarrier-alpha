// Voice Desk's tile beside Coding on Home, for owners. Home has one such place and gives it to the first plugin in its
// order that offers a tile: pi.onboarding's Show me around, while that plugin is on, comes before this one.
import { homePath, useMe, useMessages } from "@earendil-works/pi-roam/v1/web";
import type { HomeTileProps, PixelGlyph } from "@earendil-works/pi-roam/v1/web/home";
import { useLayoutEffect } from "react";
import { VoiceDeskApp } from "./contract.ts";
import { messages } from "./messages.ts";

/** A sound wave on the brand's pixel grid. */
const WAVE: PixelGlyph = {
	columns: 7,
	cells: [
		[2, 0, "coral"],
		[1, 1, "coral"],
		[2, 1, "coral"],
		[3, 1, "coral"],
		[2, 2, "yellow"],
		[0, 3, "yellow"],
		[1, 3, "yellow"],
		[2, 3, "yellow"],
		[3, 3, "yellow"],
		[4, 3, "yellow"],
		[2, 4, "blue"],
		[1, 5, "blue"],
		[2, 5, "blue"],
		[3, 5, "blue"],
		[2, 6, "cyan"],
	],
};

export function VoiceDeskTile({ onTile }: HomeTileProps) {
	const { t } = useMessages(messages);
	const me = useMe();
	const shown = me?.kind === "person" && me.owner;
	const title = t("app");
	useLayoutEffect(() => {
		onTile(shown ? { title, glyph: WAVE, path: homePath([], VoiceDeskApp) } : null);
	}, [onTile, shown, title]);
	return null;
}
