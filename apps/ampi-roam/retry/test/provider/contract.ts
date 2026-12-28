import { editor, obj, plugin } from "@earendil-works/pi-roam/v1";
import { type ModelId, ModelProvider, type ProviderTypeId } from "@earendil-works/pi-roam/v1/providers";

export const own = plugin("ampi-test-provider");
export const LocalProvider = own.thing("local", { implements: ModelProvider, version: 1, make: { atLeast: editor, for: "people" }, ticks: {}, input: obj({}) });
export const TYPE = "ampi-test-local" as ProviderTypeId;
export const MODEL = {
	id: "local-1" as ModelId, name: "Local", api: "openai-completions" as const, provider: TYPE, reasoning: false, input: ["text" as const],
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 128_000, maxTokens: 16_384,
};
/** Where the test's server listens. The test server runs in the test's own process. */
export const ADDRESS = "AMPI_TEST_PROVIDER_URL";
