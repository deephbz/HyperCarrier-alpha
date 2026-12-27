// Match the Coding rail's press (plugins/coding/session-rows.tsx). Hold only the pressed destination, never every
// visible session. Coding owns presence and read marks; neither changes until it shows the transcript.
import { sessionOf, Workspace, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { AgentConversation, ROOT_MAIN } from "@earendil-works/pi-roam/v1/sessions";
import { type PreHold, preHoldLocate } from "@earendil-works/pi-roam/v1/web";
import { preHoldSessionComposer } from "@earendil-works/pi-roam/v1/web/transcript";

export function prepareCoding(
	preHold: PreHold,
	workspace: WorkspaceId,
	main: ConversationKey = ROOT_MAIN,
) {
	const session = sessionOf(workspace);
	preHoldLocate(preHold, { kind: "workspace", workspace });
	preHold(Workspace, { workspace }, ["activity"]);
	preHold(AgentConversation, { session, conversation: main }, []);
	preHoldSessionComposer(preHold, session, main);
}
