// The ways to all gardens: a Cmd/Ctrl+K command, and a row in Coding's rail.
import type { FacetSelf } from "@earendil-works/pi-roam/v1";
import { type Command, command, homePath, MenuBookIcon, navigate, pageHold, useCommand, useLinkHref, useMessages } from "@earendil-works/pi-roam/v1/web";
import { CodingRailSections } from "@earendil-works/pi-roam/v1/web/coding";
import { messages } from "../messages.ts";
import { GardensApp, gardenPlugin } from "../plugin.ts";
import css from "./rail-row.module.css";

const OpenGardens: Command = { id: gardenPlugin.id("open"), title: messages.message("open"), icon: MenuBookIcon };

function CommandHold() {
	useCommand(OpenGardens, () => navigate(homePath([], GardensApp)));
	return null;
}

function RailRow() {
	const { t } = useMessages(messages);
	return (
		<a className={css.row} data-gardens-open="" href={useLinkHref()(homePath([], GardensApp))}>
			<MenuBookIcon /> {t("app")}
		</a>
	);
}

export function entries(self: FacetSelf): void {
	command(self, OpenGardens);
	pageHold(self, CommandHold);
	self.contribute(CodingRailSections, [{ slot: "header", part: gardenPlugin.id("open-app"), order: 4, component: RailRow }]);
}
