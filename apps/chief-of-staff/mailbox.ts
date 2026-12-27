// One connection to the mailbox. The Worker rings a WebSocket when something is unread; the messages are then read,
// handed over and acknowledged over its MCP endpoint, in that order, so a crash in between hands a message over again
// and never loses it (`deliver` must know a message it already took). Nothing here logs an address, a key or a text.
import { checkValue, int, obj, type Static, str } from "@earendil-works/pi-roam/v1";

/** What this needs of a message; the Worker may send more. */
const Message = obj({ n: int(), id: str(), from: str(), text: str(), at: str() });
export type Message = Static<typeof Message>;

/** The part of a tool's answer read here. */
type Answer = { readonly content?: readonly { readonly text?: unknown }[]; readonly isError?: boolean };

/** How often a quiet connection is tried, and how long its answer may take. */
const PING_MS = 60_000;
const PONG_MS = 10_000;
/** The watch over the connection; a gap much longer than its step means that the machine slept. */
const STEP_MS = 5_000;
const CALL_MS = 30_000;

export type Listening = {
	readonly url: string;
	readonly key: string;
	readonly signal: AbortSignal;
	deliver(message: Message): Promise<void>;
	/** The connection stands and everything unread was handed over. */
	connected(): void;
};

/** Hands over what is unread now and from then on. Ends only by rejecting: with `signal`'s end or a lost connection. */
export async function listen({ url, key, signal, deliver, connected }: Listening): Promise<never> {
	const authorization = `Bearer ${key}`;

	async function call(name: string, args: object): Promise<unknown> {
		const response = await fetch(`${url}/mcp`, {
			method: "POST",
			headers: { authorization, "content-type": "application/json", accept: "application/json" },
			body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
			redirect: "error",
			signal: AbortSignal.any([signal, AbortSignal.timeout(CALL_MS)]),
		});
		if (!response.ok) throw new Error(`the mailbox answered ${name} with HTTP ${response.status}`);
		const { result } = (await response.json()) as { result?: Answer };
		const text = result?.content?.[0]?.text;
		if (typeof text !== "string" || result?.isError === true) throw new Error(`the mailbox refused ${name}`);
		return JSON.parse(text);
	}

	async function drain(): Promise<void> {
		const taken = new Set<number>();
		for (;;) {
			const inbox = (await call("inbox", {})) as readonly Message[];
			if (!Array.isArray(inbox)) throw new Error("the mailbox sent an inbox this cannot read");
			if (inbox.length === 0) return;
			for (const { n, id, from, text, at } of inbox) {
				const message = { n, id, from, text, at };
				if (checkValue(Message, message) !== undefined)
					throw new Error("the mailbox sent a message this cannot read");
				if (taken.has(n)) throw new Error("the mailbox keeps a message that was acknowledged");
				await deliver(message);
				await call("ack", { ns: [n] });
				taken.add(n);
			}
		}
	}

	// First over HTTP, which says why it refuses (a WebSocket does not).
	await drain();
	signal.throwIfAborted();
	// Node's WebSocket takes headers; the DOM's type does not know it.
	const init = { headers: { authorization } } as unknown as string[];
	const socket = new WebSocket(`${url.replace(/^http/, "ws")}/ws`, init);
	const { promise: lost, reject } = Promise.withResolvers<never>();
	const lose = (why: string) => reject(new Error(why));
	const aborted = () => reject(signal.reason);
	signal.addEventListener("abort", aborted, { once: true });
	const opening = Date.now();
	let looked = opening;
	let asked: number | undefined = opening;
	let heard = opening;
	const watch = setInterval(() => {
		const now = Date.now();
		if (now - looked > 3 * STEP_MS) lose("the machine slept");
		looked = now;
		// The mailbox said goodbye; the event waits for the line itself to end, which can take long.
		if (socket.readyState >= WebSocket.CLOSING) lose("the mailbox closed the connection");
		// After the mailbox's goodbye the line can stay open for long, and "close" waits for its end.
		if (socket.readyState === WebSocket.CLOSING) lose("the mailbox is closing the connection");
		else if (asked !== undefined && now - asked > PONG_MS) lose("the mailbox stopped answering");
		else if (asked === undefined && now - heard >= PING_MS) {
			asked = now;
			socket.send("ping");
		}
	}, STEP_MS);
	let draining: Promise<void> | undefined;
	let again = false;
	/** One drain at a time; a ring during one makes it look once more. */
	const ring = async () => {
		if (draining !== undefined) {
			again = true;
			return;
		}
		do {
			again = false;
			draining = drain();
			await draining;
		} while (again);
		draining = undefined;
		connected();
	};
	socket.addEventListener("message", ({ data }) => {
		heard = Date.now();
		asked = undefined;
		if (data !== "pong") ring().catch(reject);
	});
	socket.addEventListener("error", () => lose("the mailbox connection failed"));
	socket.addEventListener("close", ({ code }) => lose(`the mailbox closed the connection (${code})`));
	try {
		return await lost;
	} finally {
		clearInterval(watch);
		signal.removeEventListener("abort", aborted);
		socket.close();
		// A drain under way settles before a new connection starts one of its own.
		await draining?.catch(() => {});
	}
}
