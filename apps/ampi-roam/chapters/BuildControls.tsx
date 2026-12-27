// Opening Arc never starts construction. Each confirmation funds at most one native generation.
import type { SessionId } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import {
	PageConnection,
	useAction,
	type Held,
	useMe,
	useRegistry,
} from "@earendil-works/pi-roam/v1/web";
import { useSessionSide } from "@earendil-works/pi-roam/v1/web/transcript";
import { useState } from "react";
import { preview } from "../side/predictions.ts";
import {
	type ChapterBuild,
	type ChapterSnapshot,
	type Preview,
	type BuildResult,
} from "./contract.ts";

type Props = {
	session: SessionId;
	conversation: ConversationKey;
	snapshot: ChapterSnapshot | null;
	held: Held<typeof ChapterBuild> | undefined;
};
const outcome: Record<BuildResult["status"], string> = {
	done: "Arc saved.",
	partial: "One window saved. Continue to include more messages.",
	busy: "Another build is running.",
	uncertain:
		"The outcome is unknown. Check the saved Arc before starting again. Another build may charge again.",
	failed:
		"Build failed. Any previous Arc is unchanged. A model call may have been charged.",
	stale:
		"History, model or revision changed. Check again. Use Rebuild if earlier messages changed.",
	empty: "No messages to summarize yet.",
};
export function BuildControls(props: Props) {
	const me = useMe();
	if (me?.kind !== "person" || !me.owner) return null;
	return (
		<Controls
			key={`${me.person}:${props.session}:${props.conversation}:${!!props.held}`}
			{...props}
		/>
	);
}
function Controls({ session, conversation, snapshot, held }: Props) {
	const connection = useRegistry(PageConnection);
	const online = connection === undefined || connection === "connected";
	const area = useSessionSide()?.area;
	const action = useAction(held);
	const [offer, show] = useState<{
		preview: Preview;
		requestId: string;
		rebuild: boolean;
	}>();
	const [notice, tell] = useState("");
	const busy = action.pending || snapshot?.status === "building";
	const locked = !online || !held || busy;
	async function prepare(rebuild: boolean) {
		if (!held || locked) return;
		tell("");
		const result = await action.run(async (ctx) => {
			const predicted = await preview.take(area, held.plain, session, conversation);
			if (predicted && predicted.revision === (snapshot?.revision ?? 0)) return predicted;
			return held.plain.preview({ session, conversation }, ctx);
		});
		const answer = result.kind === "done" ? result.value : null;
		if (!answer || "unavailable" in answer) {
			const why = answer && "unavailable" in answer ? answer.unavailable : undefined;
			tell(
				why === "history-too-large"
					? "This history is too large for Arc: over 200,000 entries or 64 MB of selected prose."
					: why === "no-model"
						? "Arc needs this conversation's DeepSeek model with Use access. Choose it in Coding, then try again."
						: why === "no-access"
							? "Arc needs Read and Send access to an open conversation."
							: why === "busy"
								? "Another build is running, or the session is still opening. Try again shortly."
								: "Could not prepare this build. Check the connection and try again.",
			);
			return;
		}
		if (!answer.count) {
			tell(outcome.empty);
			return;
		}
		show({ preview: answer, requestId: crypto.randomUUID(), rebuild });
	}
	async function confirm() {
		if (!held || locked || !offer) return;
		const {
			requestId,
			rebuild,
			preview: { provider, model, through, fingerprint, revision },
		} = offer;
		const result = await action.run((ctx) =>
			held.plain.build(
				{
					session,
					conversation,
					requestId,
					rebuild,
					provider,
					model,
					through,
					fingerprint,
					revision,
				},
				ctx,
			),
		);
		show(undefined);
		tell(outcome[result.kind === "done" ? result.value.status : "uncertain"]);
	}
	const changed = offer && offer.preview.revision !== (snapshot?.revision ?? 0);
	return (
		<div style={{ overflowWrap: "anywhere" }}>
			{offer && !action.pending ? (
				<div role="group" aria-label="Confirm Arc build">
					<p>
						{offer.rebuild
							? "Start over from the first Rarebit."
							: "Build the next chapter summary window."}{" "}
						{offer.preview.count} messages available through #
						{offer.preview.through}.
					</p>
					<p>
						Send selected conversation prose, including inherited messages,
						usage totals and any prior summary needed, to{" "}
						<strong>
							{offer.preview.providerName} · {offer.preview.model}
						</strong>
						. The session provider’s administrator controls the account and
						endpoint. One paid call at most, up to 80k estimated input and 16k
						output tokens. No tools or chat message.
					</p>
					{changed ? (
						<p>Arc changed. Cancel and review the new version.</p>
					) : null}
					<button type="button" disabled={locked || changed} onClick={confirm}>
						Confirm build
					</button>{" "}
					<button type="button" onClick={() => show(undefined)}>
						Cancel
					</button>
				</div>
			) : (
				<>
					<button
						type="button"
						disabled={locked}
						onClick={() => prepare(false)}
					>
						{busy
							? offer || snapshot?.status === "building"
								? "Building…"
								: "Checking…"
							: snapshot?.status === "partial"
								? "Continue"
								: "Build"}
					</button>{" "}
					{!snapshot?.receipt && !notice && <span>Needs a conversation on Pi Roam's DeepSeek provider.</span>}
					{snapshot?.receipt && (
						<button
							type="button"
							disabled={locked}
							onClick={() => prepare(true)}
						>
							Rebuild
						</button>
					)}
				</>
			)}
			{notice && <p role="status">{notice}</p>}
		</div>
	);
}
