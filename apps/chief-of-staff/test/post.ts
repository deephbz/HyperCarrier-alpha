// A stand-in mailbox: the contract of README.md, "The mailbox it expects", with switches for what goes wrong.
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo, Socket } from "node:net";
import { type WebSocket, WebSocketServer } from "ws";

export type Post = Awaited<ReturnType<typeof post>>;

export async function post(key: string) {
	const inbox: { n: number; id: string; from: string; text: string; at: string }[] = [];
	const sockets = new Set<WebSocket>();
	const wrong = { ack: false, down: false };
	const seen = { calls: 0, acked: [] as number[], pings: 0 };
	let last = 0;
	const allowed = (request: IncomingMessage) => request.headers.authorization === `Bearer ${key}` && !wrong.down;
	const server = createServer(async (request, response) => {
		let body = "";
		for await (const part of request) body += part;
		seen.calls++;
		if (!allowed(request)) return void response.writeHead(401).end();
		const { name, arguments: args } = JSON.parse(body).params;
		if (name === "ack" && wrong.ack) return void response.writeHead(500).end();
		if (name === "ack")
			for (const n of args.ns) {
				seen.acked.push(n);
				inbox.splice(
					inbox.findIndex((m) => m.n === n),
					1,
				);
			}
		const text = JSON.stringify(name === "inbox" ? inbox : { ok: true });
		response.setHeader("content-type", "application/json");
		response.end(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text }] } }));
	});
	const bells = new WebSocketServer({ noServer: true });
	server.on("upgrade", (request, socket, head) => {
		if (!allowed(request)) return void socket.end("HTTP/1.1 401 Unauthorized\r\n\r\n");
		bells.handleUpgrade(request, socket, head, (bell) => {
			sockets.add(bell);
			bell.on("close", () => sockets.delete(bell));
			bell.on("message", (data) => {
				if (String(data) === "ping") {
					seen.pings++;
					bell.send("pong");
				}
			});
			bell.send(JSON.stringify({ unread: inbox.length }));
		});
	});
	await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
	const cut = () => {
		for (const bell of sockets) bell.terminate();
	};
	/** Says goodbye and then holds the line open without a word, as some hosts do for ten seconds and more. */
	const lingering: WebSocket[] = [];
	const linger = () => {
		for (const bell of sockets) {
			lingering.push(bell);
			const { _socket: line } = bell as unknown as { _socket: Socket };
			line.pause();
			line.write(Buffer.from([0x88, 2, 4001 >> 8, 4001 & 255]));
		}
		sockets.clear();
	};
	return {
		linger,
		url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
		inbox,
		sockets,
		wrong,
		seen,
		send(from: string, id: string, text: string) {
			inbox.push({ n: ++last, id, from, text, at: new Date().toISOString() });
			for (const bell of sockets) bell.send(JSON.stringify({ unread: inbox.length }));
		},
		cut,
		close() {
			cut();
			for (const bell of lingering) bell.terminate();
			server.close();
			server.closeAllConnections();
		},
	};
}
