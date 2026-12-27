import { method, obj, plugin, Session, SessionId } from "@earendil-works/pi-roam/v1";
import { ConversationKey } from "@earendil-works/pi-roam/v1/harness";

export const Branch = plugin("ampi-test-branch").remote("branch", {
	version: 1,
	params: { session: SessionId },
	hostAddress: ({ session }) => Session({ session }),
	admission: obj({}),
	methods: { create: method(obj({}), ConversationKey) },
});
