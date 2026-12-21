// Register the session tools together: a Chord facet contributes each registry once.
import { createChapterModel } from "./chapters/model.ts";
import { installReachWorker, reachExtension } from "./reach/worker.ts";
import { installChaptersWorker } from "./chapters/worker.ts";
import { installContinuity } from "./continuity/authority.ts";
import { installCompactWorker } from "./compact/worker.ts";
import { installFindWorker } from "./evidence/find-worker.ts";
import { installMetricsWorker } from "./metrics/worker.ts";
import { defineFacet } from '@earendil-works/p4/v1';
import { HarnessPlugins } from '@earendil-works/p4/v1/worker/harness';

export default defineFacet((host, self) => {
  const { extension, call } = createChapterModel();
  installChaptersWorker(host, call);
  installReachWorker(host);
  installFindWorker(host);
  installCompactWorker(host);
  installMetricsWorker(host, self);
  self.contribute(HarnessPlugins, [extension, reachExtension, installContinuity(host, self)]);
});
