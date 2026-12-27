// Purpose: the AmPi app's address, apart from the app, so the ways into it (entry.tsx) name its pages as it parses them.
import type { RouteShape } from "@earendil-works/pi-roam/v1/web";
import { parseTimeline } from "../overview/fleet.ts";

/** The app's pages. Overview is the app's own address; `~overview` reads as it too. */
export type BoardAddress = "overview" | "timeline";
export const boardRoute: RouteShape<BoardAddress> = {
	parse(parts) {
		if (!parts.length) return { value: "overview", inner: [] };
		const [head, ...rest] = parts;
		if (head === "~overview" && !rest.length) return { value: "overview", inner: [] };
		// The Timeline's own state (unit, Team mode, range) is its piece after `~timeline`; malformed state reads as
		// the default Timeline.
		if (head === "~timeline") return { value: "timeline", inner: parseTimeline(rest) ? rest : [] };
		return undefined;
	},
	format: (value) => (value === "timeline" ? ["~timeline"] : []),
};
