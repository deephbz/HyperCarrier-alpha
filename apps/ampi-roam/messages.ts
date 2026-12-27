import { ampiPlugin } from "./plugin.ts";

export const messages = ampiPlugin.messages({
	en: { app: "AmPi", rarebit: "Rarebit", arc: "Arc", usage: "Usage", team: "Team", reports: "Reports", diagnostics: "Diagnostics",
		openApp: "Open AmPi", openOverview: "Open AmPi Overview", openTimeline: "Open AmPi Timeline" },
	de: { app: "AmPi", rarebit: "Rarebit", arc: "Arc", usage: "Usage", team: "Team", reports: "Berichte", diagnostics: "Diagnose",
		openApp: "AmPi öffnen", openOverview: "AmPi Overview öffnen", openTimeline: "AmPi Timeline öffnen" },
});
