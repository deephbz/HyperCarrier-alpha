// Deterministic, window-local projections of committed Roam entries. No classifier or delivery inference.
import type { SessionId } from "@earendil-works/pi-roam/v1";
import {
	type ConversationKey,
	type InputAuthor,
	inputAuthor,
	saidParts,
} from "@earendil-works/pi-roam/v1/harness";
import type { EntryRecord } from "@earendil-works/pi-roam/v1/web";

export type EvidenceTarget = { session: SessionId; conversation: ConversationKey };
export type EvidenceSource = EvidenceTarget & {
	entry: EntryRecord["id"];
	// A fork includes entries written in another conversation.
	origin: EntryRecord["conversationId"];
};
export type EvidenceView = "rarebit" | "usage" | "arc";
export type EvidenceRow = {
	source: EvidenceSource;
	kind: string;
	time: number | undefined;
	label: string;
	prose: string;
	role: "user" | "assistant" | undefined;
	author?: InputAuthor["kind"] | "unattributed";
	outcome?: string;
	tokens?: number;
};

function text(parts: readonly { type: string; text?: string }[]) {
	return parts.flatMap((p) => (p.type === "text" && typeof p.text === "string" ? [p.text] : [])).join("\n\n");
}

export function project(target: EvidenceTarget, entry: EntryRecord): EvidenceRow {
	const message = entry.model?.[0];
	const stamp = message?.timestamp;
	const row: EvidenceRow = {
		source: {
			session: target.session,
			conversation: target.conversation,
			entry: entry.id,
			origin: entry.conversationId,
		},
		kind: entry.kind,
		time: stamp && Number.isFinite(new Date(stamp).getTime()) ? stamp : undefined,
		label: entry.kind,
		prose: "",
		role: undefined,
	};
	if (entry.kind === "pi.compaction") row.label = "Context compacted";
	if (entry.kind === "pi.assistant" && message?.role === "assistant") {
		row.outcome = message.stopReason;
		const u = message.usage;
		if (u) {
			const parts = [u.input, u.output, u.cacheRead, u.cacheWrite];
			// Reasoning and image tokens are already in output. Do not silently zero a missing component.
			if (parts.every((n) => Number.isSafeInteger(n) && n >= 0))
				row.tokens = parts.reduce((a, b) => a + b, 0);
			else if (Number.isSafeInteger(u.totalTokens) && u.totalTokens >= 0) row.tokens = u.totalTokens;
		}
		row.label = `Assistant · ${message.stopReason}`;
		if (message.stopReason === "toolUse" || message.stopReason === "stop") {
			row.prose = text(message.content);
			if (row.prose.trim()) row.role = "assistant";
		}
	} else if (message?.role === "user") {
		const author = inputAuthor(entry);
		// Context markers can also contribute user-role model messages. They are not inputs.
		if (!author && entry.kind !== "pi.user") return row;
		row.author = author?.kind ?? "unattributed";
		row.label = author ? `${author.name} · ${author.kind}` : "Input · sender unknown";
		const content = message.content;
		row.prose = typeof content === "string" ? content : text(author ? saidParts(content, entry) : content);
		if (row.prose.trim()) row.role = "user";
	} else if (entry.kind === "pi.tool-result" && message?.role === "toolResult") {
		row.label = `${message.toolName} · ${message.isError ? "tool error" : "tool result"}`;
	}
	return row;
}
