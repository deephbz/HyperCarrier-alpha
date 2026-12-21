// Types of lock.mjs (the perf and journey run lock). Authority: the .mjs beside this file.

export type LockOwner = { pid: number; label: string; started: number; token: string };
export const PERF_HOME: string;
export const RUN_LOCK: string;
/** The current holder, or undefined when the lock is free. */
export function lockHolder(lock?: string): LockOwner | undefined;
/** The holder (undefined when free) and the live waiters, oldest first. */
export function lockStatus(lock?: string): { holder: (LockOwner & { dead: boolean }) | undefined; waiters: LockOwner[] };
/** Takes the lock and returns its release function; see the .mjs for `wait`, `onWait` and the `pause` test hook. */
export function acquireRunLock(label: string, options?: {
	lock?: string;
	wait?: boolean;
	timeoutMs?: number;
	graceMs?: number;
	pollMs?: number;
	onWait?: (owner: LockOwner) => void;
	pause?: (point: "before-clear" | "after-move") => unknown;
}): Promise<() => void>;
