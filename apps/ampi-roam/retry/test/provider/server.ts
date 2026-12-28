// No sign-in and no key: a real provider kind would put its key into this machine's keychain.
import { constant, defineFacet, invalid } from "@earendil-works/pi-roam/v1";
import { DEFAULT_PROMPT_CACHE, type ModelsRefreshedAt } from "@earendil-works/pi-roam/v1/providers";
import { thingServer } from "@earendil-works/pi-roam/v1/server";
import { ModelDefinitions, ModelRows, modelRows } from "@earendil-works/pi-roam/v1/server/providers";
import { ADDRESS, LocalProvider, MODEL, own, TYPE } from "./contract.ts";

const Rows = own.local("rows", { version: 1, params: {}, members: { rows: ModelRows } });
const none = async () => { throw invalid("args", "not in this test"); };
export default defineFacet((host, self) => {
	const { id: model, name, reasoning, contextWindow, cost } = MODEL;
	host.serve(Rows, (_params, object) => ({ rows: modelRows(object, constant([{ model, name, reasoning, thinkingLevels: ["off" as const], contextWindow, cost }])) }));
	thingServer(host, LocalProvider, {
		implement: ({ self: object }) => ({
			info: constant({ providerType: TYPE, providerName: "Local", method: "api_key" as const, status: "signedIn" as const, catalog: { kind: "listed" as const } }),
			models: object.list("models", object.get(Rows, {}).rows).value,
			authorize: async () => ({ auth: { apiKey: "none" } }),
			modelsRefreshedAt: constant<ModelsRefreshedAt>({ kind: "none" }),
			promptCache: constant(DEFAULT_PROMPT_CACHE),
			signInAgain: none, refreshModels: none, setPromptCache: none,
		}),
	});
	self.contribute(ModelDefinitions, [{ kind: LocalProvider.name, definition: async () => ({ ...MODEL, baseUrl: process.env[ADDRESS]! }), typed: async () => [] }]);
});
