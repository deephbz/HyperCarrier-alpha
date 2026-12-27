// One SQLite ledger in the session worker. Only the latest projection is large; each admitted
// request retains its immutable preview pins and result, never a second copy of the transcript.
import {
	eq, type FacetHost, invalid, json, map, method, nullable, obj, type PiRoamPrincipal, queries, query, str,
} from "@earendil-works/pi-roam/v1";
import { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { ampiPlugin } from "../plugin.ts";
import { BuildInput, BuildResult, ChapterSnapshot } from "./contract.ts";

const conversation = str<ConversationKey>();
const Heads = ampiPlugin.table("chapter-heads", {
	version: 1, key: ["conversation"], columns: { conversation, snapshot: json(ChapterSnapshot, { version: 1 }) },
});
const Commands = ampiPlugin.table("chapter-commands", {
	version: 1, key: ["conversation", "requestId"], columns: {
		conversation, requestId: str(), input: json(BuildInput, { version: 1 }), result: json(BuildResult, { version: 1 }),
	},
});
const command = obj({ conversation: ConversationKey, input: BuildInput });
export const ChapterStore = ampiPlugin.local("chapter-store", {
	version: 1, params: {}, members: {
		latest: queries(ChapterSnapshot, { one: obj({ conversation: ConversationKey }) }),
		/** Every conversation's head, in conversation order: the Overview's bounded read. */
		heads: queries(obj({ conversation: ConversationKey, snapshot: ChapterSnapshot }), { all: obj({}) }),
		running: map(str()),
		replay: method(command, nullable(BuildResult)),
		claim: method(command, nullable(BuildResult)),
		finish: method(obj({ conversation: ConversationKey, requestId: str(), result: BuildResult, built: nullable(ChapterSnapshot) }), BuildResult),
	},
});

function prior(old: { input: BuildInput; result: BuildResult }, input: BuildInput): BuildResult {
	for (const field of Object.keys(input) as (keyof BuildInput)[]) {
		if (input[field] !== old.input[field]) throw invalid("args", "Arc: request id already used for another build");
	}
	return old.result;
}

export function installChapterStore(host: FacetHost<PiRoamPrincipal>) {
	host.serve(ChapterStore, (_, self) => {
		const heads = self.table(Heads);
		const commands = self.table(Commands);
		// Only this live object can be running. After interruption the durable value is already uncertain.
		const running = self.writable<Record<string, string>>({});
		const release = (key: string) => {
			const next = { ...running.value };
			delete next[key];
			running.set(next);
		};
		return {
			running: self.derive([running], ([keys]) => keys),
			latest: self.queries(heads, { reads: ["snapshot"], map: row => row.snapshot }, {
				one: ({ conversation }: { conversation: ConversationKey }) => query(Heads).where(row => eq(row.conversation, conversation)),
			}),
			heads: self.queries(heads, { reads: ["conversation", "snapshot"], map: ({ conversation, snapshot }) => ({ conversation, snapshot }) }, {
				// Key order: the conversation key.
				all: (_: Record<never, never>) => query(Heads),
			}),
			replay: ({ conversation, input }, ctx) => self.tx(async tx => {
				const old = await tx.get(commands, { conversation, requestId: input.requestId });
				return old ? prior(old, input) : null;
			}, ctx),
			claim: async ({ conversation, input }, ctx) => {
				if (running.value[conversation] !== undefined) return { status: "busy", revision: input.revision } as const;
				running.set({ ...running.value, [conversation]: input.requestId });
				let admitted = false;
				try {
					const replay = await self.tx(async tx => {
						const { requestId } = input;
						const old = await tx.get(commands, { conversation, requestId });
						if (old) return prior(old, input);
						const head = (await tx.get(heads, { conversation }))?.snapshot;
						const revision = head?.revision ?? 0;
						if (revision !== input.revision) return { status: "stale", revision } as const;
						const result: BuildResult = { status: "uncertain", revision: revision + 1 };
						const snapshot: ChapterSnapshot = { origins: {}, unpriced: [], count: 0, through: 0, ...head, ...result, requestId };
						tx.put(commands, { conversation, requestId, input, result });
						tx.put(heads, { conversation, snapshot });
						return null;
					}, ctx);
					admitted = replay === null;
					return replay;
				} finally { if (!admitted) release(conversation); }
			},
			finish: async ({ conversation, requestId, result, built }, ctx) => {
				if (running.value[conversation] !== requestId) throw invalid("args", "Arc: inactive request");
				try {
					return await self.tx(async tx => {
						const command = await tx.get(commands, { conversation, requestId });
						const head = (await tx.get(heads, { conversation }))?.snapshot;
						if (!command || !head || head.requestId !== requestId || head.revision !== result.revision)
							throw invalid("args", "Arc: superseded build");
						const snapshot = { ...(built ?? head), ...result, requestId };
						tx.put(heads, { conversation, snapshot });
						tx.put(commands, { ...command, result });
						return result;
					}, ctx);
				} finally { release(conversation); }
			},
		};
	});
}
