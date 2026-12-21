// The test bootstrap (test/isolate.ts) refuses a server bound to a live port (7879-7895) before it binds, in every
// listen form. The first assertion proves the guard is installed, so a run without it fails before any bind.
import "./bound.ts";
import assert from "node:assert/strict";
import http from "node:http";
import net, { type AddressInfo } from "node:net";
import { test } from "node:test";
import { guardListen, isLivePort, LIVE_PORTS } from "./isolate.ts";

test("every listen form on a live port throws before it binds; port 0 still binds", async () => {
	assert.equal(net.Server.prototype.listen.name, "refuseLivePorts", "the guard is installed; nothing below binds without it");
	const forms: [string, () => unknown][] = [
		["a number", () => net.createServer().listen(LIVE_PORTS.first)],
		["a number and a host", () => net.createServer().listen(7880, "127.0.0.1")],
		["options", () => net.createServer().listen({ port: LIVE_PORTS.last, host: "127.0.0.1" })],
		["a numeric string", () => net.createServer().listen("7887")],
		["an HTTP server", () => http.createServer().listen(7890)],
	];
	for (const [form, bind] of forms) assert.throws(bind, (error: NodeJS.ErrnoException) => error.code === "AMPI_LIVE_PORT" && /may not bind port 78\d\d/.test(error.message), form);
	const server = net.createServer();
	await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
	try { assert.ok(!isLivePort((server.address() as AddressInfo).port)); } finally { await new Promise((resolve) => server.close(resolve)); }
});

test("the range is exactly 7879-7895", () => {
	assert.deepEqual([7878, 7879, 7895, 7896, undefined].map(isLivePort), [false, true, true, false, false]);
});

// Node normalizes a port the way `+port` does after a trim (validatePort in node:internal/validators): on Node 24,
// " 45678 ", "45678.0", "4.5678e4" and "0xb26e" each bound TCP port 45678, positional and in options. The guard must read
// every such form as the port Node binds. A fake underlying listen records what would bind, so nothing binds here.
test("a live port in any form that Node normalizes throws before the underlying listen; pipes and port 0 pass", () => {
	const passed: unknown[][] = [];
	const listen = guardListen(function fake(this: net.Server, ...args: unknown[]) { passed.push(args); return this; } as typeof net.Server.prototype.listen);
	const call = (...args: unknown[]) => Reflect.apply(listen, net.createServer(), args);
	const live = [" 7879 ", "7879.0", "7.879e3", "0x1ec7", "\t7895\n", 7879.0, "+7880"];
	for (const port of live) {
		for (const [form, args] of [["positional", [port]], ["positional with a host", [port, "127.0.0.1"]], ["options", [{ port, host: "127.0.0.1" }]]] as const)
			assert.throws(() => call(...args), (error: NodeJS.ErrnoException) => error.code === "AMPI_LIVE_PORT", `${form} ${JSON.stringify(port)}`);
	}
	assert.deepEqual(passed, [], "no live form reached the underlying listen");
	const allowed: unknown[][] = [[0], ["0"], [" 0 "], [{ port: 0 }], [], [{ host: "127.0.0.1" }], ["/tmp/ampi.sock"], [{ path: "/tmp/ampi.sock" }], ["\\\\.\\pipe\\ampi"], [7878], ["7896"], [" "], ["7879x"]];
	for (const args of allowed) call(...args);
	assert.deepEqual(passed, allowed, "pipes, port 0, ports outside the range and non-ports reach the underlying listen unchanged");
});
