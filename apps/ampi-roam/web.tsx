import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { appView, TaskAltIcon } from "@earendil-works/pi-roam/v1/web";
import { Board } from "./board/Board.tsx";
import { boardRoute } from "./board/route.ts";
import { messages } from "./messages.ts";
import { composerPart, SessionParts } from "@earendil-works/pi-roam/v1/web/transcript";
import { sessionSideParts } from "./side/parts.tsx";
import { TranscriptQuote } from "./annotation/TranscriptQuote.tsx";
import { ReportDraft } from "./side/ReportDraft.tsx";
import { ComposerHud } from "./compact/Hud.tsx";
import { AmpiApp, ampiPlugin } from "./plugin.ts";
import { ampiEntries } from "./board/entry.tsx";

export default defineFacet((_host, self) => {
	self.contribute(Translations, messages.translations);
	self.contribute(SessionParts, sessionSideParts);
	// Auto Compact is a figure of the footer row, beside Pi Roam's own (compact/Hud.tsx): it adds no row.
	composerPart(self, { slot: "footer", part: ampiPlugin.id("context"), component: ComposerHud });
	composerPart(self, { slot: "below", part: ampiPlugin.id("quote"), component: TranscriptQuote });
	composerPart(self, { slot: "below", part: ampiPlugin.id("report-draft"), component: ReportDraft });
	appView(self, {
		id: AmpiApp,
		title: messages.message("app"),
		icon: TaskAltIcon,
		component: Board,
		route: boardRoute,
	});
	// Cmd/Ctrl+K's Open AmPi Overview and Timeline, and the AmPi button in the Coding rail's header.
	ampiEntries(self);
});
