// Purpose: the ways between Coding and the AmPi app. Two Cmd/Ctrl+K commands, Open AmPi Overview and Open AmPi
// Timeline, handled at the page level so they run from every app; an AmPi button in the Coding rail's header, after
// Search and Inbox; and the app's own "← Coding" link back.
// Scope: each way opens the app at the place the page shows (a session in Coding), as the chrome's Switch app does, and
// at home where the page shows none. "← Coding" opens that same place in Coding, so the round trip is one click each
// way, whatever page of the app the reader moved to. The app has no page of its own per session.
import { IconButton, Tooltip } from "@earendil-works/elanor-react";
import type { FacetSelf } from "@earendil-works/p4/v1";
import { CodingApp } from "@earendil-works/p4/v1/coding";
import {
	type Command,
	command,
	homePath,
	type Links,
	navigate,
	pageHold,
	type Target,
	TaskAltIcon,
	useCommand,
	useLinkHref,
	useLinks,
	useMessages,
} from "@earendil-works/p4/v1/web";
import { CodingRailSections } from "@earendil-works/p4/v1/web/coding";
import { type Route, useRoute } from "@earendil-works/p4/v1/web/kit";
import { messages } from "../messages.ts";
import { AmpiApp, ampiPlugin } from "../plugin.ts";
import { type BoardAddress, boardRoute } from "./route.ts";

export const OpenOverview: Command = { id: ampiPlugin.id("open-overview"), title: messages.message("openOverview"), icon: TaskAltIcon };
export const OpenTimeline: Command = { id: ampiPlugin.id("open-timeline"), title: messages.message("openTimeline"), icon: TaskAltIcon };

/** The place the address shows: a target (a session, a project), or none at home and at an unknown address. */
export function hereOf(route: Route): Target | undefined {
	return route.kind === "target" || route.kind === "at" ? route.target : undefined;
}

/** Where the AmPi app's `page` opens from `here`: that place in the app, else the app's home. */
export function ampiPath(links: Links, based: (path: string) => string, here: Target | undefined, page: BoardAddress): string {
	const piece = boardRoute.format(page);
	return here ? links.href(here, { kind: "app", app: AmpiApp, piece }) : based(homePath(piece, AmpiApp));
}

/** Handles both commands for the page's life, at the place the page shows when one runs. */
function AmpiCommandsHold() {
	const here = hereOf(useRoute());
	const links = useLinks();
	const open = (page: BoardAddress) => () => {
		const piece = boardRoute.format(page);
		if (here) links.open(here, { kind: "app", app: AmpiApp, piece });
		else navigate(homePath(piece, AmpiApp));
	};
	useCommand(OpenOverview, open("overview"));
	useCommand(OpenTimeline, open("timeline"));
	return null;
}

/**
 * The Coding rail header's AmPi button: an icon button like Search and Inbox, but a link, so a modified click opens a
 * new tab: the anchor keeps `role="link"` over Base UI's button role and drops IconButton's `type="button"`. It sits
 * in the drawer on a phone and hides with the collapsed sidebar, as the rail does; Cmd/Ctrl+K stays everywhere.
 */
export function AmpiRailEntry() {
	const { t } = useMessages(messages);
	const href = ampiPath(useLinks(), useLinkHref(), hereOf(useRoute()), "overview");
	const label = t("openApp");
	return (
		<Tooltip.Root>
			<Tooltip.Trigger
				render={
					<IconButton aria-label={label} density="compact" nativeButton={false}
						render={<a data-ampi-open="" href={href} role="link" type={undefined} />} />
				}
			>
				<TaskAltIcon />
			</Tooltip.Trigger>
			<Tooltip.Portal>
				<Tooltip.Positioner side="bottom">
					<Tooltip.Popup>{label}</Tooltip.Popup>
				</Tooltip.Positioner>
			</Tooltip.Portal>
		</Tooltip.Root>
	);
}

/** The app's way back: `focus` (the place it was opened at) in Coding, else Coding's home. */
export function CodingLink({ focus, className }: { readonly focus: Target | null; readonly className?: string }) {
	const links = useLinks();
	const based = useLinkHref();
	const href = focus ? links.href(focus, { kind: "app", app: CodingApp }) : based(homePath([], CodingApp));
	return <a className={className} data-ampi-coding="" href={href}>← Coding</a>;
}

/** The commands, their handler and the rail button, from the web facet. Inbox is the rail header's 4; this is 5. */
export function ampiEntries(self: FacetSelf): void {
	command(self, OpenOverview);
	command(self, OpenTimeline);
	pageHold(self, AmpiCommandsHold);
	self.contribute(CodingRailSections, [{ slot: "header", part: ampiPlugin.id("open-app"), order: 5, component: AmpiRailEntry }]);
}
