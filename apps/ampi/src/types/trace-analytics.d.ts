// Types of the trace-analytics reader modules that AmPi imports as plain ESM.
// Scope: the exports of apps/trace-analytics/src/sources/{transcript-range,transcript,session-state,spend}.mjs.
// trace-analytics is a submodule, so these declarations live here, and each `declare module` pattern matches the
// relative import path that ends in that file. A pattern module only applies when TypeScript finds no typed file, so
// a declaration beside the source in trace-analytics would take over without a change here.
// Authority: the .mjs sources. Update this file in the same change as a submodule bump that changes a shape.

declare module "*trace-analytics/src/sources/session-state.mjs" {
	/** Entry kinds that observe() assigns; Pi uses all but none of the Claude- or Codex-only kinds. */
	export type EntryKind = "human" | "injected" | "assistant" | "tool" | "other" | "compaction" | "branch-summary";
	/** Text of a message content value: a string, or the joined text parts of a block array. */
	export function textOf(content: unknown): string;
	/** Whether a user text is a known harness wrapper rather than a human turn. */
	export function injected(text: string): boolean;
	/** The configured Host name; throws on a value that is not one ref segment. */
	export function checkHost(host?: string): string;
	/** `<host>/<session>` */
	export function sessionRef(host: string, session: string): string;
	/** `<host>/<session>#<entry>` */
	export function entryRef(host: string, session: string, entry: string): string;
	export function parseRef(ref: string): { host: string; harness: string; session: string; entry: string | null };
	/** `<host>#pi` or `<host>#durable`; throws for a harness no AmPi source serves. */
	export function linkKey(ref: string): string;
	/** Whether a cwd is a scratch directory; null without a cwd. */
	export function isScratch(cwd: string | null | undefined): boolean | null;
}

declare module "*trace-analytics/src/sources/transcript.mjs" {
	import type { EntryKind } from "trace-analytics/src/sources/session-state.mjs";

	/** One native Session JSONL line, as JSON.parse returns it. Fields depend on `type`. */
	export type PiNativeLine = { type?: string; id?: string; [field: string]: any };
	/** Usage of one assistant entry. `cost` is the provider total in USD. */
	export type TranscriptUsage = { input: number | null; output: number | null; cacheRead: number | null; cacheWrite: number | null; cost: number | null };
	export type TranscriptBlock =
		| { type: "text"; text: string }
		| { type: "thinking"; text: string }
		/** `args` is null in a range preview: tool arguments stay on disk. */
		| { type: "toolCall"; id: string | null; name: string | null; args: unknown }
		| { type: "image"; mimeType: string | null };
	/** One Session entry as the reader returns it (transcriptEntry). Optional fields depend on the native line type. */
	export type TranscriptEntry = {
		ref: string;
		id: string;
		parent: string | null;
		/** Epoch ms of the native timestamp, or null when it does not parse. */
		t: number | null;
		kind: EntryKind;
		/** The tool name of a tool result. */
		name: string | null;
		/** Message lines only. */
		role?: string | null;
		model?: string;
		provider?: string;
		usage?: TranscriptUsage;
		/** How an assistant turn ended (`stop`, `toolUse`, `length`, `error`, `aborted`), and the provider's error text. */
		stop?: string;
		error?: string;
		/** Bash executions and custom lines. */
		text?: string;
		result?: { callId: string | null; isError: boolean; text: string };
		blocks?: TranscriptBlock[];
		customType?: string | null;
		/** Compaction and branch-summary lines. */
		summary?: string | null;
	};
	/** TranscriptEntry of a native Pi line and its ENTRY observation. */
	export function transcriptEntry(line: PiNativeLine, observation: object, host: string): TranscriptEntry;
	/** Text covered by the in-Session substring search. No image bytes. */
	export function mirrorEntryText(line: PiNativeLine): string;
	/** A live reader of one Pi Session file. Nothing is read until refresh(). */
	export function openPiSession(path: string, options?: { host?: string }): {
		path: string;
		host: string;
		/** reset: true means `added` is the whole active branch. */
		refresh(): Promise<{ reset: boolean; added: TranscriptEntry[] }>;
		session(): Record<string, unknown> | null;
		entries(): TranscriptEntry[];
	};
}

declare module "*trace-analytics/src/sources/transcript-range.mjs" {
	import type { PiNativeLine, TranscriptEntry } from "trace-analytics/src/sources/transcript.mjs";

	export type { PiNativeLine, TranscriptEntry };
	/** A range preview: text fields are shortened to the preview budget, and toolCall args are null. */
	export type TranscriptPreview = TranscriptEntry & { truncated: boolean };
	export type RangeBranch = "complete" | "partial";
	export type RangeInfo = {
		/** `<index version>:<digest>:<offset>`, or null before the first refresh. */
		version: string | null;
		bytes: number;
		branch: RangeBranch;
		invalidLines: number;
		count: number;
		peakHeap: number;
	};
	export type RefreshOptions = {
		force?: boolean;
		verify?: "boundary" | "full";
		/** A witness() string; needs verify "full". */
		expectedPrefix?: string;
	};
	export type RefreshResult = RangeInfo & {
		/** Set: a refresh always leaves an indexed version. */
		version: string;
		reset: boolean;
		replayed: boolean;
		added: number;
		/** undefined without expectedPrefix. */
		extendsExpected: boolean | undefined;
	};
	export type VerificationStep = { kind: "pending" | "matched" | "changed"; bytesRead: number; version: string | null; prefixMatches: boolean };
	export type VerificationCursor = { step(maxBytes: number): VerificationStep; close(): void };
	export type RepairStep = { kind: "pending"; bytesRead: number } | { kind: "done"; bytesRead: number; value: RefreshResult };
	export type RepairCursor = { step(maxBytes: number): Promise<RepairStep>; close(): Promise<void> };
	/** One active-branch record: the native line, its entry, and where its bytes are. */
	export type VisitRecord = { native: PiNativeLine; entry: TranscriptEntry; position: number; offset: number; length: number };
	export type RangeSession = {
		id: string;
		host: string;
		ref: string;
		cwd: string | null;
		title: string | null;
		started: number | null;
		updated: number | null;
		tip: string | null;
		header: { parentSession: string | null; timestamp: string | null } | null;
	};
	/** A disk-backed active-branch reader of one Pi Session file (openPiSessionRange). */
	export type PiRangeReader = {
		refresh(options?: RefreshOptions, readProvider?: (at: number, length: number) => Buffer | Promise<Buffer>): Promise<RefreshResult>;
		startVerification(prefix?: { offset: number; digest: string }): VerificationCursor;
		/** Rebuilds the index from a private read and visits the whole active branch. */
		startRepair(visitor: (record: VisitRecord) => void): RepairCursor;
		/** A JSON prefix witness for refresh({ verify: "full", expectedPrefix }). */
		witness(): string;
		page(options?: { before?: string | null; limit?: number; version?: string }): { entries: TranscriptPreview[]; more: boolean; version: string | null; branch: RangeBranch };
		/** The full entry with `full`, else its preview; undefined when the id is not indexed. */
		entry(id: string, options?: { full?: boolean; version?: string }): TranscriptEntry | TranscriptPreview | undefined;
		entryBytes(id: string, options?: { offset?: number; limit?: number }): { text: string; next: number; more: boolean; format: "native-json" };
		info(): RangeInfo;
		visit(visitor: (record: VisitRecord) => void, options?: { after?: string | null }): void;
		/** null before the Session header is read. */
		session(): RangeSession | null;
		close(): void;
	};
	/** Open never writes. `timeout` (ms) waits out another connection's lock; without it a lock fails with errcode 5. */
	export function openPiSessionRange(path: string, options: { host?: string; indexPath: string; previewChars?: number; timeout?: number }): PiRangeReader;
}

declare module "*trace-analytics/src/sources/spend.mjs" {
	export type SpendClass = "responses" | "failed" | "compaction" | "tools";
	export type RuleSpend = { rule: string; usd: number | null; tokens: number | null; covers: SpendClass[]; mixed?: true };
	export const SPEND_RULE: "provider-cost/1";
	export const CLASSES: readonly SpendClass[];
	export const HISTORY_COVERS: readonly SpendClass[];
	/** Spend of one durable Session from its `pi.usage` document. */
	export function durableSpend(usage: unknown): RuleSpend;
	/** Spend of one Pi Session from its own assistant entries. */
	export function piSpend(entries: readonly ({ usage?: unknown } | null | undefined)[]): RuleSpend;
	export function piSpendOfTotal(usd: number | null): RuleSpend;
	/** The members' sum, covering only the classes every member covers. */
	export function teamSpend(members: readonly { usd: number | null; tokens?: number | null; covers: readonly SpendClass[] }[]): RuleSpend;
	/** What a figure leaves out, as the label prints it: '' when it covers every class. */
	export function spendSuffix(spend: { covers: readonly SpendClass[]; mixed?: boolean }): string;
	export function spendLabel(spend: { usd: number | null; covers: readonly SpendClass[]; mixed?: boolean }): string;
}
