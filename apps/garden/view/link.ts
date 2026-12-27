// The one way to a garden: beside its conversation, in Coding.
import type { SessionId } from "@earendil-works/pi-roam/v1";
import { CodingApp } from "@earendil-works/pi-roam/v1/coding";
import { useLinks } from "@earendil-works/pi-roam/v1/web";
import { useMemo } from "react";

export function useGardenHref(): (session: string, garden: string) => string {
	const links = useLinks();
	return useMemo(() => (session, garden) => links.href({ kind: "workspace", workspace: session as SessionId }, { kind: "app", app: CodingApp, piece: ["~thing", garden] }), [links]);
}
