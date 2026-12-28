// Pi's own request code, so a cut connection gives the error that it gives in real life.
import { defineFacet } from "@earendil-works/pi-roam/v1";
import { openAICompletionsApi } from "@earendil-works/pi-roam/v1/worker";
import { HarnessSettings, thingHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import { ModelProviderCode } from "@earendil-works/pi-roam/v1/worker/providers";
import { LocalProvider, TYPE } from "./contract.ts";

export default defineFacet((_host, self) => {
	thingHarness(self, LocalProvider);
	// Pi Roam's own attempts, as many as ever but sooner: 14 seconds a failure otherwise.
	self.contribute(HarnessSettings, { retry: { maxRetries: 3, baseDelayMs: 50 } });
	self.contribute(ModelProviderCode, [{
		kind: LocalProvider.name,
		load: async () => ({ id: TYPE, name: "Local", auth: { apiKey: { name: "none", resolve: async () => undefined } }, getModels: () => [], ...openAICompletionsApi() }),
	}]);
});
