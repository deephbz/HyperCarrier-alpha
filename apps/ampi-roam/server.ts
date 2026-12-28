// AmPi's server facet: the board's session selection, reach, Arc and metrics. The owner's work stays in native Inbox.
import { installReachServer } from "./reach/server.ts";
import { installChapterServer } from "./chapters/server.ts";
import { defineFacet } from "@earendil-works/pi-roam/v1";
import { serveSelections } from "@earendil-works/pi-roam/v1/server";
import { installBudgetServer } from "./continuity/server.ts";
import { BoardReports, BoardSessions } from "./board/directory.ts";
import { installRetryServer } from "./retry/server.ts";
import { installMetricsServer } from "./metrics/server.ts";

export default defineFacet((host, self) => {
	installChapterServer(host);
	installBudgetServer(host);
	serveSelections(host, [BoardSessions, BoardReports]);
	installReachServer(host, self);
	installMetricsServer(host, self);
	installRetryServer(host);
});
