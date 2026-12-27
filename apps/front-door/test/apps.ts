// Stand-ins for the owner's other app plugins: the names, icons and rail buttons the Home knows them by.
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

const APPS = [
	{ plugin: "hc.ampi", app: "app", title: "AmPi", icon: "TaskAltIcon", rail: "data-ampi-open" },
	{ plugin: "hc.studies", app: "app", title: "Studies", icon: "MonitoringIcon", rail: "data-studies-open" },
	{ plugin: "test.voice", app: "desk", title: "Voice Desk", icon: "MonitoringIcon", rail: undefined },
] as const;

/** Writes them below `folder`; answers their folders. */
export async function writeApps(folder: string): Promise<string[]> {
	return Promise.all(
		APPS.map(async ({ plugin, app, title, icon, rail }) => {
			const at = join(folder, plugin);
			await mkdir(at, { recursive: true });
			const write = (name: string, text: string) => writeFile(join(at, name), text);
			await write(
				"plugin.json",
				JSON.stringify({
					name: plugin,
					version: "0.1.0",
					title,
					description: "A stand-in.",
					requires: ["pi.coding"],
				}),
			);
			await write("package.json", JSON.stringify({ name: plugin, private: true, type: "module" }));
			await write(
				"web.tsx",
				`import { defineFacet, plugin, Translations } from "@earendil-works/pi-roam/v1";
import { appView, ${icon} } from "@earendil-works/pi-roam/v1/web";
import { CodingRailSections } from "@earendil-works/pi-roam/v1/web/coding";
const own = plugin("${plugin}");
const messages = own.messages({ en: { app: "${title}" } });
export default defineFacet((_host, self) => {
	self.contribute(Translations, messages.translations);
	appView(self, { id: own.app("${app}"), title: messages.message("app"), icon: ${icon}, component: () => <p data-stand-in="">${title}</p> });
	${rail === undefined ? "" : `self.contribute(CodingRailSections, [{ slot: "header", part: own.id("open"), order: 5, component: () => <a ${rail}="" href="/">${title}</a> }]);`}
});
`,
			);
			return at;
		}),
	);
}
