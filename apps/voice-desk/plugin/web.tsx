// The voice plugin on the page: the Voice Desk app and its tile on Home.
import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { appView, MonitoringIcon } from "@earendil-works/pi-roam/v1/web";
import { homePart } from "@earendil-works/pi-roam/v1/web/home";
import { VoiceDeskApp } from "./contract.ts";
import { VoiceDesk } from "./desk.tsx";
import { messages } from "./messages.ts";
import { voicePlugin } from "./plugin.ts";
import { VoiceDeskTile } from "./tile.tsx";

export default defineFacet((_host, self) => {
	appView(self, { id: VoiceDeskApp, title: messages.message("app"), icon: MonitoringIcon, component: VoiceDesk });
	homePart(self, { slot: "tile", part: voicePlugin.id("desk"), component: VoiceDeskTile });
	self.contribute(Translations, messages.translations);
});
