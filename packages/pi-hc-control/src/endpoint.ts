// Per-Session unix socket and descriptor under <agentDir>/hc-control/.
// Type annotations only: Node and Pi's jiti both strip them, so the runtime code is plain JavaScript.
import { createHash, randomBytes } from "node:crypto";
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import net, { type Socket } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import type { CarrierTarget } from "./observation.ts";

export const SCHEMA = "hc-control/1";
// sockaddr_un.sun_path is 104 bytes on macOS and 108 on Linux, including NUL.
export const MAX_SOCKET_PATH_BYTES = 103;
export const MAX_FRAME_BYTES = 8 * 1024 * 1024;

/** One decoded JSON frame in, one reply out. */
export type FrameHandler = (frame: unknown) => unknown;
/** A listening transport; `close()` ends every open connection. */
export type Listener = { close(): Promise<void> };
/** The descriptor file a client reads to find a Session's socket. */
export type Descriptor = {
  schema: typeof SCHEMA;
  sessionId: string;
  sessionFile: string | null;
  pid: number;
  nonce: string;
  startedAt: string;
  version: unknown;
  socket: string;
  state?: "reloading";
  targetStamp?: unknown;
  deadline?: number;
  carrierTargets?: CarrierTarget[];
};

/** Pi's own rule (config.js getAgentDir): PI_CODING_AGENT_DIR, else ~/.pi/agent. */
export function resolveAgentDir(env: NodeJS.ProcessEnv = process.env): string {
  const dir = env.PI_CODING_AGENT_DIR;
  if (dir) return dir === "~" ? homedir() : dir.startsWith("~/") ? join(homedir(), dir.slice(2)) : dir;
  return join(homedir(), ".pi", "agent");
}

export const controlDir = (agentDir = resolveAgentDir()) => join(agentDir, "hc-control");

const uid = () => (typeof process.getuid === "function" ? process.getuid() : undefined);

/** Create or verify a private directory: real directory, ours, mode 0700. */
export function ensurePrivateDir(dir: string): string {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const stat = lstatSync(dir);
  if (!stat.isDirectory()) throw new Error(`${dir} is not a directory`);
  const me = uid();
  if (me !== undefined && stat.uid !== me) throw new Error(`${dir} is owned by another user`);
  if ((stat.mode & 0o777) !== 0o700) chmodSync(dir, 0o700);
  return dir;
}

const fits = (path: string) => Buffer.byteLength(path, "utf8") <= MAX_SOCKET_PATH_BYTES;

/** Preferred socket path, or a shorter private fallback when it would not fit. */
export function socketPathFor(dir: string, sessionId: string, { tmp = tmpdir() }: { tmp?: string } = {}): { path: string; dir: string } {
  const name = `${sessionId}.sock`;
  const preferred = join(dir, name);
  if (fits(preferred)) return { path: preferred, dir };
  const short = `${createHash("sha256").update(sessionId).digest("hex").slice(0, 16)}.sock`;
  const bases = [...new Set([tmp, "/tmp"])].map((base) => join(base, `hc-ctl-${uid() ?? "u"}`));
  for (const base of bases)
    for (const file of [name, short]) if (fits(join(base, file))) return { path: join(base, file), dir: base };
  throw new Error("no socket path fits the platform limit");
}

export function pidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

export function readDescriptor(path: string): Descriptor | undefined {
  try {
    const value = JSON.parse(readFileSync(path, "utf8"));
    return value?.schema === SCHEMA ? value : undefined;
  } catch {
    return undefined;
  }
}

const unlinkQuiet = (path: string) => {
  try {
    unlinkSync(path);
  } catch {}
};

/** Remove descriptors (and their sockets) whose process is gone. */
export function sweepStale(dir: string): string[] {
  const removed: string[] = [];
  let names: string[] = [];
  try {
    names = readdirSync(dir);
  } catch {
    return removed;
  }
  for (const name of names) {
    if (!name.endsWith(".json")) continue;
    const path = join(dir, name);
    const descriptor = readDescriptor(path);
    if (!descriptor || pidAlive(descriptor.pid)) continue;
    unlinkQuiet(descriptor.socket ?? join(dir, `${descriptor.sessionId}.sock`));
    unlinkQuiet(path);
    removed.push(descriptor.sessionId);
  }
  return removed;
}

function serveConnection(socket: Socket, handle: FrameHandler) {
  let buffer = "";
  socket.setEncoding("utf8");
  const reply = (value: unknown) => {
    if (!socket.destroyed && socket.writable) socket.write(`${JSON.stringify(value)}\n`);
  };
  socket.on("data", (chunk: string) => {
    buffer += chunk;
    if (buffer.length > MAX_FRAME_BYTES) {
      reply({ id: null, ok: false, error: { code: "too_large", message: "frame exceeds limit" } });
      socket.end();
      buffer = "";
      return;
    }
    let newline;
    while ((newline = buffer.indexOf("\n")) !== -1) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (!line) continue;
      let frame: any;
      try {
        frame = JSON.parse(line);
      } catch {
        reply({ id: null, ok: false, error: { code: "bad_request", message: "invalid JSON" } });
        continue;
      }
      Promise.resolve(handle(frame)).then(reply, (error) =>
        reply({ id: frame?.id ?? null, ok: false, error: { code: "internal", message: String(error) } }),
      );
    }
  });
  socket.on("error", () => {});
}

export function listenUnix(path: string, handle: FrameHandler): Promise<Listener> {
  return new Promise((resolve, reject) => {
    const sockets = new Set<Socket>();
    const server = net.createServer((socket) => {
      sockets.add(socket);
      socket.on("close", () => sockets.delete(socket));
      serveConnection(socket, handle);
    });
    server.once("error", reject);
    server.listen(path, () => {
      server.off("error", reject);
      server.on("error", () => {});
      resolve({
        close: () =>
          new Promise<void>((done) => {
            for (const socket of sockets) socket.destroy();
            server.close(() => done());
          }),
      });
    });
  });
}

/**
 * Open the Session's socket and write its descriptor. Returns `close()`,
 * which removes only what this instance owns (matching nonce).
 * `close({ reloading: { targetStamp, deadline } })` is the close before a Pi
 * reload: it removes the socket but rewrites the descriptor with
 * `state: "reloading"`, so a client waits for the reloaded endpoint until
 * `deadline` (epoch ms) instead of taking another route. `targetStamp` is the
 * build the reload should load, or null when unknown.
 */
export async function openEndpoint({
  agentDir = resolveAgentDir(),
  sessionId,
  sessionFile,
  version,
  handle,
  listen = listenUnix,
  tmp,
  nonce = randomBytes(16).toString("hex"),
  pid = process.pid,
  carrierTargets = undefined,
}: {
  agentDir?: string;
  sessionId: string;
  sessionFile?: string | null;
  version?: unknown;
  handle: FrameHandler;
  listen?: (path: string, handle: FrameHandler) => Promise<Listener>;
  tmp?: string;
  nonce?: string;
  pid?: number;
  carrierTargets?: CarrierTarget[];
}) {
  if (typeof sessionId !== "string" || !/^[A-Za-z0-9._-]+$/.test(sessionId))
    throw new Error("sessionId is not a safe file name");
  const dir = ensurePrivateDir(controlDir(agentDir));
  sweepStale(dir);
  const socket = socketPathFor(dir, sessionId, { tmp });
  if (socket.dir !== dir) ensurePrivateDir(socket.dir);
  // A previous holder of this path is either dead (swept) or replaced by us.
  unlinkQuiet(socket.path);
  const server = await listen(socket.path, handle);
  try {
    chmodSync(socket.path, 0o600);
  } catch {}
  const descriptor: Descriptor = {
    schema: SCHEMA,
    sessionId,
    sessionFile: sessionFile ?? null,
    pid,
    nonce,
    startedAt: new Date().toISOString(),
    version,
    socket: socket.path,
    // Where this process runs (observation.ts carrierTargetsFrom), so a reader joins carrier targets without a socket call.
    ...(carrierTargets ? { carrierTargets } : {}),
  };
  const descriptorPath = join(dir, `${sessionId}.json`);
  const temporary = `${descriptorPath}.${nonce}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(descriptor)}\n`, { mode: 0o600 });
  renameSync(temporary, descriptorPath);

  let closed = false;
  const owned = () => {
    const current = readDescriptor(descriptorPath);
    return !current || current.nonce === nonce; // else a newer process took this Session
  };
  const removeOwned = () => {
    if (!owned()) return;
    unlinkQuiet(descriptorPath);
    unlinkQuiet(socket.path);
  };
  const onExit = () => removeOwned();
  process.once("exit", onExit);
  return {
    descriptor,
    descriptorPath,
    socketPath: socket.path,
    async close({ reloading = undefined }: { reloading?: { targetStamp?: unknown; deadline: number } } = {}) {
      if (closed) return;
      closed = true;
      process.off("exit", onExit);
      if (reloading && owned()) {
        const held: Descriptor = { ...descriptor, state: "reloading", targetStamp: reloading.targetStamp ?? null, deadline: reloading.deadline };
        writeFileSync(temporary, `${JSON.stringify(held)}\n`, { mode: 0o600 });
        renameSync(temporary, descriptorPath);
        unlinkQuiet(socket.path);
      } else removeOwned();
      await server.close();
    },
  };
}
