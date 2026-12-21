import "./bound.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import type { WebSocketRoute } from "playwright";
import { component, componentPage, src } from "./component-page.ts";
import { ENGINE_NAMES, engineSkip } from "./engines.ts";

// The real ThreadView and RarebitView with the real stylesheets in Chromium and WebKit; only the hub is a script on the page's
// WebSocket. A user message reads the same in the main transcript and in the Rarebit messages panel: one shared class
// carries its colors (owner request, backlog "You" style).

const HOST = { id: "devbox", link: "devbox#pi", label: "devbox", kind: "pi-local", status: "connected" };
const THREAD = "pi:s1";

const YOU = component("you-style", `
	import React from 'react';
	import { createRoot } from 'react-dom/client';
	import { ThreadView } from ${src("components/ThreadView.tsx")};
	import { RarebitView } from ${src("views/rarebit/View.tsx")};
	const threadId = window.THREAD;
	const summary = { id: threadId, title: 'You style', createdAt: 0, updatedAt: 0, kind: 'thread', activity: 'idle', queued: 0, costUsd: 0 };
	const h = React.createElement;
	createRoot(document.getElementById('root')).render(h('div', { style: { display: 'flex', height: '600px' } },
		h('div', { className: 'main-slot', style: { flex: 1, height: '600px' } },
			h(ThreadView, { host: 'devbox', threadId, summary, models: [], panel: undefined, setPanel() {} })),
		h('div', { style: { flex: 1, height: '600px', overflow: 'auto' } }, h(RarebitView, { host: 'devbox', threadId }))));
`);

const thread = { conversationId: "s1", hiddenBefore: false, entries: [
	{ id: "e0", kind: "user", text: "Question", images: 0, ts: 0 },
	{ id: "e1", kind: "assistant", blocks: [{ type: "text", text: "Answer." }] },
], live: {}, inbox: {}, agent: { cwd: "/work" }, usage: { costUsd: 0 } };
const kinds = { user: 0, continuation: 0, stop: 0, toolCalls: 0, toolResults: 0, thinking: 0, summary: 0, other: 0 };
const rarebit = {
	items: [{ id: "e0", kind: "user", t: "2026-10-25T00:00:00.000Z", text: "Question" }, { id: "e1", kind: "stop", t: "2026-10-25T00:00:01.000Z", text: "Answer." }],
	stats: { user: 1, continuation: 0, stop: 1, compactions: 0, rarebitTokens: 2, totalTokens: 2, ratio: 1 },
	diagnosis: { session: kinds, live: kinds, entries: 2, ms: 1 }, selector: "default", revision: 1, more: false, sourceVersion: "v1",
};

const side = { id: "side-1", at: "2026-10-25T00:00:02.000Z", count: 2, included: 2, omittedChars: 0, revision: 1, model: "test/model", turns: [{ question: "Side question", answer: "Side answer." }] };

for (const engine of ENGINE_NAMES) test(`You style (${engine}): a user message has the same colors in the transcript and the Rarebit messages panel`, { skip: engineSkip(engine) }, async (t) => {
	const hub = (client: WebSocketRoute) => {
		const send = (frame: unknown) => client.send(JSON.stringify(frame));
		send({ t: "hosts", hosts: [HOST] });
		client.onMessage((message) => {
			const frame = JSON.parse(String(message));
			if (frame.t === "sub") {
				const topic = frame.topic ?? {};
				send({ t: "snap", sid: frame.sid, value: topic.kind === "thread" ? thread : topic.kind === "view" && topic.view === "rarebit" ? rarebit : topic.kind === "threads" ? { threads: {} } : {} });
			} else if (frame.t === "req" && frame.op === "view.rarebit.ask") send({ t: "res", id: frame.id, ok: true, value: { side } });
			else if (frame.t === "req" || frame.t === "hub") send({ t: "res", id: frame.id, ok: false, error: { code: "unsupported", message: "not in this test" } });
		});
	};
	const { page } = await componentPage(t, { engine, serve: YOU, timeout: 5000, navigation: 5000, context: { viewport: { width: 1400, height: 700 } }, globals: { THREAD }, hub });
	await page.locator(".msg.user[data-entry=e0]").waitFor();
	await page.locator(".rb-message[data-rarebit=e0]").waitFor();
	// Only user messages carry the shared class: never an assistant entry, a stop, or a side answer.
	const shared = () => page.evaluate(() => [...document.querySelectorAll(".you")].map((n) => (n as HTMLElement).dataset.entry ?? (n as HTMLElement).dataset.rarebit ?? (n.closest(".rb-side") ? "side" : n.className)));
	assert.deepEqual(await shared(), ["e0", "e0"], "the shared \"you\" class marks the transcript and Rarebit user messages only");
	const look = (selector: string, label: string) => page.evaluate(([selector, label]) => {
		const box = document.querySelector<HTMLElement>(selector)!;
		const head = getComputedStyle(box.querySelector<HTMLElement>(label)!);
		const s = getComputedStyle(box);
		return { shared: box.classList.contains("you"), background: s.backgroundColor, border: `${s.borderTopWidth} ${s.borderTopStyle} ${s.borderTopColor}`, label: `${head.color} ${head.fontWeight}` };
	}, [selector, label] as const);
	const looks: Record<string, Awaited<ReturnType<typeof look>>> = {};
	for (const scheme of ["light", "dark"] as const) {
		await page.emulateMedia({ colorScheme: scheme });
		const inTranscript = looks[scheme] = await look(".msg.user[data-entry=e0]", ".who > span");
		const inPanel = await look(".rb-message[data-rarebit=e0]", ".rb-message-heading");
		assert.deepEqual(inTranscript, inPanel, `${scheme}: the transcript user message differs from the Rarebit one`);
		assert.ok(inTranscript.shared, `${scheme}: both user messages carry the shared "you" class`);
		const assistant = await look(".msg[data-entry=e1]", "*");
		assert.ok(!assistant.shared && assistant.border !== inTranscript.border, `${scheme}: an assistant entry takes the user message style`);
	}
	// A side ask replaces the panel list with its question, in the same style, and its answer, without it.
	await page.getByRole("textbox", { name: "Ask on the side" }).fill("Side question");
	await page.getByRole("textbox", { name: "Ask on the side" }).press("Enter");
	await page.locator(".rb-side .rb-message.rb-stop").waitFor();
	assert.deepEqual(await shared(), ["e0", "side"], "the shared \"you\" class marks the transcript user entry and the side-ask question only");
	for (const scheme of ["light", "dark"] as const) {
		await page.emulateMedia({ colorScheme: scheme });
		assert.deepEqual(await look(".rb-side .rb-message.rb-user", ".rb-message-heading"), looks[scheme], `${scheme}: the side-ask question differs from the transcript user message`);
	}
});
