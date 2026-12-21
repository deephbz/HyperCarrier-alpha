// Apply the generic Durable background threshold without provider or model identifiers.
import { defineFacet } from "@earendil-works/p4/v1";
import { HarnessSettings } from "@earendil-works/p4/v1/worker/harness";
import { compactThresholdPlugin } from "./plugin.ts";

export default defineFacet((_host, self) => {
	self.contribute(HarnessSettings, { compaction: { backgroundTokens: 32_768 } });
});
