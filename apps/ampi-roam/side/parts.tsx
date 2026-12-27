// Purpose: AmPi's six panes beside the native Coding transcript (Rarebit, Arc, Usage, Team, Reports, Diagnostics), as side entries
// of `SessionParts`. Scope: tokens, titles and registration only; each pane is a thin wrapper over an existing reader.
// Address: `~side/hc.ampi.<rarebit|arc|usage|team>`, no inner piece; `~side/hc.ampi.reports[/<thing>]`;
// `~side/hc.ampi.diagnostics[/<tab>[/<conversation>]]`.
import { DescriptionIcon, InfoIcon, GroupIcon, MenuBookIcon, MonitoringIcon, plugin, ViewAgendaIcon } from "@earendil-works/pi-roam/v1/web";
import { type SessionPart, sidePart } from "@earendil-works/pi-roam/v1/web/transcript";
import { ampiPlugin } from "../plugin.ts";
import { DiagnosticsPane, DiagnosticsSide, diagnosticsRoute } from "../diagnostics/Diagnostics.tsx";
import { ArcSide } from "./Arc.tsx";
import { WarmPanes } from "./WarmPanes.tsx";
import { RarebitPane, RarebitPlacement, RarebitSide } from "./Rarebit.tsx";
import { ReportsPane, ReportsSide, reportsRoute } from "./Reports.tsx";
import { messages } from "../messages.ts";
import { TeamSide } from "./Team.tsx";
import { UsageSide } from "./Usage.tsx";

const ampiWeb = plugin(ampiPlugin.name);

export { DiagnosticsPane, RarebitPane, ReportsPane };
export const ArcPane = ampiWeb.sidePart<undefined>("arc");
export const UsagePane = ampiWeb.sidePart<undefined>("usage");
export const TeamPane = ampiWeb.sidePart<undefined>("team");

/** The panes' titles live in the plugin's one catalog: a facet may contribute Translations once. */
export const sideMessages = messages;

/**
 * Contribute to `SessionParts`. Rarebit, Arc and Reports stay mounted while hidden: they keep a reading place and a page.
 * Rarebit's `commands` places it beside the transcript the first time a session shows on a device.
 */
export const sessionSideParts: readonly SessionPart[] = [
	sidePart({
		token: RarebitPane,
		title: sideMessages.message("rarebit"),
		icon: ViewAgendaIcon,
		component: RarebitSide,
		keepMounted: true,
		// Places Rarebit beside the transcript once per person, session and device (see `RarebitPlacement`).
		commands: RarebitPlacement,
	}),
	sidePart({
		token: ArcPane,
		title: sideMessages.message("arc"),
		icon: MenuBookIcon,
		component: ArcSide,
		commands: WarmPanes,
		keepMounted: true,
	}),
	sidePart({
		token: UsagePane,
		title: sideMessages.message("usage"),
		icon: MonitoringIcon,
		component: UsageSide,
	}),
	sidePart({
		token: TeamPane,
		title: sideMessages.message("team"),
		icon: GroupIcon,
		component: TeamSide,
	}),
	sidePart({
		token: ReportsPane,
		title: sideMessages.message("reports"),
		icon: DescriptionIcon,
		component: ReportsSide,
		route: reportsRoute,
		// Kept while hidden: a comment being written and a captured revision survive a switch to another pane.
		keepMounted: true,
	}),
	sidePart({
		token: DiagnosticsPane,
		title: sideMessages.message("diagnostics"),
		icon: InfoIcon,
		component: DiagnosticsSide,
		route: diagnosticsRoute,
	}),
];
