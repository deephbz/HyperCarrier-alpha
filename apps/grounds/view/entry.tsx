// The ways to Grounds: a Cmd/Ctrl+K command, and a row in Coding's rail.
import type { FacetSelf } from "@earendil-works/pi-roam/v1";
import { type Command, command, homePath, navigate, pageHold, PublicIcon, useCommand, useLinkHref, useMessages } from "@earendil-works/pi-roam/v1/web";
import { CodingRailSections } from "@earendil-works/pi-roam/v1/web/coding";
import { messages } from "../messages.ts";
import { GroundsApp, groundsPlugin } from "../plugin.ts";
import css from "./grounds.module.css";

const OpenGrounds: Command = { id: groundsPlugin.id("open"), title: messages.message("open"), icon: PublicIcon };

function CommandHold() {
	useCommand(OpenGrounds, () => navigate(homePath([], GroundsApp)));
	return null;
}
function RailRow() {
	const { t } = useMessages(messages);
	return (
		<a className={css.railRow} data-grounds-open="" href={useLinkHref()(homePath([], GroundsApp))}>
			<PublicIcon /> {t("app")}
		</a>
	);
}

export function entries(self: FacetSelf): void {
	command(self, OpenGrounds);
	pageHold(self, CommandHold);
	self.contribute(CodingRailSections, [{ slot: "header", part: groundsPlugin.id("open-app"), order: 3, component: RailRow }]);
}
