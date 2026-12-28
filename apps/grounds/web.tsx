// Grounds on the page: its app, its view as a thing, and the person's words where they arrived.
import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { appView, PublicIcon, thingPage } from "@earendil-works/pi-roam/v1/web";
import { entryRenderer } from "@earendil-works/pi-roam/v1/web/transcript";
import { GroundsKind, GroundsView, SentEntry } from "./contract.ts";
import { messages } from "./messages.ts";
import { GroundsApp as App } from "./plugin.ts";
import { SentWords } from "./view/entries.tsx";
import { entries } from "./view/entry.tsx";
import { GROUNDS_READ, GroundsApp, GroundsScreen } from "./view/grounds-view.tsx";

export default defineFacet((_host, self) => {
	appView(self, { id: App, title: messages.message("app"), icon: PublicIcon, component: GroundsApp });
	thingPage(self, GroundsKind, {
		title: messages.message("kindTitle"),
		icon: PublicIcon,
		// Another tab in front keeps the place read and the words half written.
		views: [{ id: GroundsView, title: messages.message("view"), area: "main", component: GroundsScreen, read: GROUNDS_READ, keepMounted: true }],
	});
	entries(self);
	entryRenderer(self, SentEntry, SentWords);
	self.contribute(Translations, messages.translations);
});
