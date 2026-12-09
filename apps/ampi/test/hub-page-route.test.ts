import "./bound.ts";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { test } from "node:test";
import { engineSkip } from "./engines.ts";
import { ENGINES, routeHubPage } from "./resize-edges-fixture.ts";

// The browser fixture serves this checkout's page at the hub's origin through `routeHubPage`, which fetches each
// response from the hub. Incident (Alpha durable CI, phone-axis.test.ts on WebKit): one fetch ended in
// "route.fetch: read ECONNRESET", and the document's `page.goto` waited 20 s for a `load` that never came.
// Cause: Playwright's keep-alive agent reused an idle socket while the hub was busy across its keep-alive close; the
// hub's next timers phase closed the socket with the request unread, and the kernel reset it.
// This stand-in is a default Node HTTP server, as the hub is, with a 2 s keep-alive. Each request returns at once, and
// an IPC message makes its loop busy across that keep-alive close: the hold that makes the race deterministic.

const STAND_IN = `
const { createServer } = require("node:http");
// Requests per connection; a browser may also open a connection it never uses.
const perConnection = new Map();
const server = createServer((req, res) => { perConnection.set(req.socket, (perConnection.get(req.socket) ?? 0) + 1); res.writeHead(200, { "content-type": "text/plain" }).end("stand-in"); });
// Node's agent keeps a socket only when the server announces at least 2 s (\`Keep-Alive: timeout=2\`); the hub announces 5.
server.keepAliveTimeout = 2000;
server.keepAliveTimeoutBuffer = 0;
process.on("message", (message) => {
	// Busy in an I/O callback, as hub work is: the next loop turn runs expired timers before it reads new requests.
	if (message.busyMs) { const until = Date.now() + message.busyMs; while (Date.now() < until) {} }
	process.send({ requests: [...perConnection.values()] });
});
server.listen(0, "127.0.0.1", () => process.send({ port: server.address().port }));
`;

for (const [engine, type, path] of ENGINES) {
	test(`hub page route ${engine}: a fetch after the hub was busy across its keep-alive close still loads the page`, { skip: engineSkip(engine) }, async (t) => {
		const child = spawn(process.execPath, ["-e", STAND_IN], { stdio: ["ignore", "inherit", "inherit", "ipc"] });
		t.after(() => { child.kill(); });
		const ask = async (message: object) => { child.send(message); return (await once(child, "message"))[0] as { port?: number; requests: number[] }; };
		const { port } = (await once(child, "message"))[0] as { port: number };
		const origin = `http://127.0.0.1:${port}`;
		const browser = await type.launch({ headless: true, ...(path() ? { executablePath: path() } : {}) });
		t.after(() => browser.close());
		// Only the fixture's fetches reach the stand-in: the app does not start, and no other request leaves the page.
		const page = await (await browser.newContext({ javaScriptEnabled: false })).newPage();
		await page.route("**/*", (route) => route.abort());
		const failures: string[] = [];
		await routeHubPage(page, origin, failures);
		await page.goto(`${origin}/`, { timeout: 10_000 });
		// The hold: the hub's loop is busy past the keep-alive deadline of every idle socket, and the next document fetch
		// arrives during it. The reply comes after the busy time, so the fetch below starts first.
		const busy = ask({ busyMs: 2500 });
		await new Promise((resolve) => setTimeout(resolve, 500));
		await page.goto(`${origin}/?again=1`, { timeout: 10_000 });
		await busy;
		assert.deepEqual(failures, [], "every hub fetch succeeds");
		const seen = await ask({});
		assert.ok(seen.requests.length >= 2 && seen.requests.every((count) => count === 1), `every hub fetch takes its own connection; requests per connection: ${JSON.stringify(seen.requests)}`);
	});
}
