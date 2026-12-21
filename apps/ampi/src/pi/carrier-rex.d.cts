// Types of the Rex carrier (carrier-rex.cjs).
import type { Carrier, CarrierErrorCode, CarrierEvent, ProcessInfo } from "./carrier.cjs";

export interface RexCarrierOptions {
	/** A Rex host label, a server address, or "local" (resolved once to the local endpoint). */
	server: string;
	/** Absolute path to rex; default $REX_BIN, $REX_BIN_DIR/rex, PATH, then known install places. */
	bin?: string;
	/** Bound of each non-streaming rex call (default 15000). */
	timeoutMs?: number;
	/** Base environment of rex children (default process.env); REX_BLOCK and REX_SERVER are always removed. */
	env?: NodeJS.ProcessEnv;
	/** Tests only. */
	execFile?: typeof import("node:child_process").execFile;
	spawn?: typeof import("node:child_process").spawn;
}
export interface RexCarrier extends Carrier { kind: "rex" }
export declare function createRexCarrier(options: RexCarrierOptions): RexCarrier;
export declare function findRexBin(env?: NodeJS.ProcessEnv, explicit?: string): string | null;
export declare function normalizeEvent(raw: unknown): CarrierEvent[];
export declare function mapProcess(reply: unknown): ProcessInfo;
export declare function classify(status: number | null, stderr: string, spawnError?: unknown): CarrierErrorCode;
/** True when label is Rex's default for window id (`Window <last 8 hex digits>`); layout() reports such a window as ''. */
export declare function isDefaultWindowLabel(id: string, label: string): boolean;
