import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { CodingApp } from "@earendil-works/pi-roam/v1/coding";
import { HomeApp } from "@earendil-works/pi-roam/v1/home";
import {
	AppsIcon,
	appView,
	command,
	HomeIcon,
	homePath,
	PiSettings,
	pageHold,
	useCommand,
	useLinkHref,
	useLinks,
	useMessages,
	ValueRow,
} from "@earendil-works/pi-roam/v1/web";
import { CodingRailSections } from "@earendil-works/pi-roam/v1/web/coding";
import { OpenTop, useFront, useTop } from "./front.ts";
import { FrontDoorHome } from "./home.tsx";
import { messages } from "./messages.ts";
import { FrontDoorApp, homePlugin } from "./plugin.ts";
import { TopInRail } from "./rail.tsx";

export default defineFacet((_host, self) => {
	appView(self, { id: FrontDoorApp, title: messages.message("app"), icon: HomeIcon, component: FrontDoorHome });
	command(self, OpenTop);
	pageHold(self, TopCommand);
	self.contribute(CodingRailSections, [
		{ slot: "header", part: homePlugin.id("top"), order: 0, component: TopInRail },
	]);
	self.contribute(PiSettings, [
		{ slot: "this-pi", part: homePlugin.id("original"), order: 12, component: OriginalHomeRow },
	]);
	self.contribute(Translations, messages.translations);
});

/** ⌘K's command and its key, on every page, while the session can be opened. */
function TopCommand() {
	const top = useTop(useFront());
	return top === undefined || top.state === "gone" ? null : <Handled target={top.target} />;
}

function Handled({ target }: { readonly target: NonNullable<ReturnType<typeof useTop>>["target"] }) {
	const links = useLinks();
	useCommand(OpenTop, () => links.open(target, { kind: "app", app: CodingApp }));
	return null;
}

/** Pi's own Home, with its models and things, in Settings under This Pi. */
function OriginalHomeRow() {
	const { t } = useMessages(messages);
	const href = useLinkHref()(homePath([], HomeApp));
	return <ValueRow Icon={AppsIcon} data={{ "data-front-door-original": "" }} href={href} label={t("originalHome")} />;
}
