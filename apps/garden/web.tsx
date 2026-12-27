// The garden on the page: its view beside the conversation, the page over all gardens, and its lines in the transcript.
import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { appView, MenuBookIcon, thingPage } from "@earendil-works/pi-roam/v1/web";
import { thingMention } from "@earendil-works/pi-roam/v1/web/mentions";
import { entryRenderer } from "@earendil-works/pi-roam/v1/web/transcript";
import { GardenKind, GardenView, SentEntry, TendedEntry } from "./contract.ts";
import { messages } from "./messages.ts";
import { GardensApp as App } from "./plugin.ts";
import { SentNotes, TendedLine } from "./view/entries.tsx";
import { entries } from "./view/entry.tsx";
import { GARDEN_READ, GardenScreen } from "./view/garden-view.tsx";
import { GardensApp } from "./view/gardens.tsx";

export default defineFacet((_host, self) => {
	thingPage(self, GardenKind, {
		title: messages.message("kindTitle"),
		icon: MenuBookIcon,
		// Another tab in front keeps the place read and the words half written.
		views: [{ id: GardenView, title: messages.message("view"), area: "main", component: GardenScreen, read: GARDEN_READ, keepMounted: true }],
	});
	thingMention(self, GardenKind, { title: messages.message("kindTitle"), icon: MenuBookIcon });
	appView(self, { id: App, title: messages.message("app"), icon: MenuBookIcon, component: GardensApp });
	entries(self);
	entryRenderer(self, TendedEntry, TendedLine);
	entryRenderer(self, SentEntry, SentNotes);
	self.contribute(Translations, messages.translations);
});
