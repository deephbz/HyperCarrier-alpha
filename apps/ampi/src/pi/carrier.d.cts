// Types of the AmPi carrier seam (carrier.cjs holds the contract prose and the runtime helpers).

export type CarrierErrorCode = "unreachable" | "not_found" | "busy" | "refused" | "unknown";
export type ProgramState = "idle" | "working" | "done" | "blocked" | "error";
export type Direction = "right" | "down" | "left" | "up";

/** server: on the server's own machine, the exact REX_SERVER its programs see; compare with sameServer(). */
export interface CarrierIdentity { carrier: string; server: string; version: string; apiRevision: number | null }
/** Fractions (0..1) of the window. */
export interface Rect { x: number; y: number; width: number; height: number }
export interface LayoutTarget { id: string; label: string; rect: Rect | null }
export interface LayoutWindow { id: string; label: string; targets: LayoutTarget[] }
export interface LayoutGroup { id: string; label: string; windows: LayoutWindow[] }
export type CarrierLayout = LayoutGroup[];
export interface TargetInfo { id: string; group: string | null; window: string | null; label: string | null; exists: boolean }
export interface ForegroundProcess { pid: number; name: string; argv0: string | null; cwd: string | null }
export interface ProcessInfo { shellPid: number | null; foreground: ForegroundProcess | null; shellOwnsForeground: boolean }
/** programStatus() returns null for unknown (never idle); done and error persist until the next report. */
export interface ProgramStatus { app: string | null; state: ProgramState; kind?: string; msg?: string; since?: number }
/** command is the argv a restart would run; it can hold secrets: never log it, never forward it across the hub
 * protocol (extract the Session UUID and drop the rest). owner: the process the record belongs to; the record can
 * outlive it, so check resumeOwnsForeground() before acting on it. */
export interface ResumeOwner { pid: number; name: string }
export interface ResumeRecord { command: string[]; app?: string; owner: ResumeOwner | null }
export interface Screen { text: string; alternate: boolean; lines: number }
export interface CreateOptions {
	beside?: string;
	direction?: Direction;
	/** With beside: the new target's share of the split, 0 < ratio < 1 (carrier default 0.5). */
	ratio?: number;
	group?: string;
	cwd?: string;
	env?: Record<string, string>;
	label?: string;
	focus?: boolean;
	command?: string[];
}
export type CarrierEvent =
	| { type: "target_created"; target: string; group: string; window?: string }
	| { type: "target_closed"; target: string; group: string }
	| { type: "program_status"; target: string; status: ProgramStatus | null }
	| { type: "process"; target: string }
	| { type: "exited"; target: string; exitCode?: number }
	| { type: "layout"; group: string }
	| { type: "group_created"; group: string; label?: string }
	| { type: "group_closed"; group: string }
	| { type: "resync" };
export type StreamState = "connected" | "reconnecting" | "closed";

export interface Carrier {
	identity(): Promise<CarrierIdentity>;
	layout(): Promise<CarrierLayout>;
	target(id: string): Promise<TargetInfo>;
	process(id: string): Promise<ProcessInfo>;
	programStatus(id: string): Promise<ProgramStatus | null>;
	resume(id: string): Promise<ResumeRecord | null>;
	screen(id: string, opts?: { tailLines?: number }): Promise<Screen>;
	type(id: string, text: string): Promise<void>;
	keys(id: string, names: string[]): Promise<void>;
	runLine(id: string, commandLine: string, opts?: { waitMs?: number }): Promise<void>;
	create(opts: CreateOptions): Promise<string>;
	label(id: string, text: string): Promise<void>;
	/** Idempotent. Never removes the target's group: an empty group stays (or the carrier rejects with refused). */
	close(id: string): Promise<void>;
	events(onEvent: (event: CarrierEvent) => void, onState?: (state: StreamState) => void): () => void;
}

export declare class CarrierError extends Error {
	constructor(code: CarrierErrorCode, message: string, detail?: unknown);
	code: CarrierErrorCode;
	detail?: unknown;
}
export declare const ERROR_CODES: readonly CarrierErrorCode[];
export declare const METHODS: readonly (keyof Carrier)[];
export declare const PROGRAM_STATES: readonly ProgramState[];
export declare const EVENT_TYPES: readonly CarrierEvent["type"][];
export declare function isCarrierError(e: unknown): e is CarrierError;
export declare function assertCarrier<T>(value: T): T & Carrier;
/** True when two server addresses name the same server (percent-encoding, bare path vs unix://, trailing slash,
 * host case, default ports). Pure; 'local' equals only 'local'. */
export declare function sameServer(a: string, b: string): boolean;
/** True when the record's owner is the target's foreground process now (same pid and name). Pure; a missing owner,
 * an empty name or no foreground is false. Check it before keys or a Session binding that rests on the record. */
export declare function resumeOwnsForeground(
	record: { owner?: ResumeOwner | null } | null | undefined,
	proc: { foreground?: { pid: number; name: string } | null } | null | undefined,
): boolean;
