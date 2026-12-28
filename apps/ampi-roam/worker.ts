// Register the session tools together: a Chord facet contributes each registry once.
import { createChapterModel } from "./chapters/model.ts";
import { installReachWorker, reachExtension } from "./reach/worker.ts";
import { installChaptersWorker } from "./chapters/worker.ts";
import { installContinuity } from "./continuity/authority.ts";
import { committedReads, installCompactWorker } from "./compact/worker.ts";
import { deadlineExtension } from "./deadline/worker.ts";
import { installDiagnostics } from "./diagnostics/worker.ts";
import { installFindWorker } from "./evidence/find-worker.ts";
import { installMetricsWorker } from "./metrics/worker.ts";
import { installRetryWorker } from "./retry/worker.ts";
import { installSwarmWorker } from "./swarm/worker.ts";
import { installTiming } from "./timing/worker.ts";
import { defineFacet } from '@earendil-works/pi-roam/v1';
import { HarnessPlugins } from '@earendil-works/pi-roam/v1/worker/harness';

export default defineFacet((host, self) => {
  const { extension, call } = createChapterModel();
  installChaptersWorker(host, call);
  installReachWorker(host);
  installFindWorker(host);
  const facts = committedReads();
  installCompactWorker(host, facts);
  installMetricsWorker(host, self);
  installSwarmWorker(host);
  installTiming(host);
  installRetryWorker(host);
  const continuity = installContinuity(host, self);
  installDiagnostics(host, { facts, inspect: continuity.inspect });
  self.contribute(HarnessPlugins, [extension, reachExtension, continuity.extension, deadlineExtension()]);
});
