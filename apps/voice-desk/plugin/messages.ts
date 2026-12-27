// The texts people read in the Voice Desk app.
import { voicePlugin } from "./plugin.ts";

export const messages = voicePlugin.messages({
	en: {
		app: "Voice Desk",
		ownerOnly: "Only this Pi's owner can see voice usage.",
		loading: "Loading…",
		time: "Total call time",
		messages: "Messages sent",
		messagesNote: "To your sessions, by voice",
		calls: "Calls",
		cost: "API-equivalent cost",
		costNote: "All engines at list price. Not a bill.",
		engines: "By engine",
		engine: "Engine",
		live: "GPT Live",
		duplex: "Gemini Duplex 1",
		gemini4: "Gemini 4 Live",
		perMinute: "List price per minute",
		enginesNote:
			"GPT Live is covered by your ChatGPT plan; its helper model is not included. Gemini is billed to your Gemini credits: Duplex's reasoning tokens come on top, and the 4 Live price is an estimate.",
		limits: "Share of plan limits (estimates)",
		limitsNote:
			"Estimated, not measured: OpenAI does not publish limit sizes. Plus is worked out from the use of one account. Pro $100 is a rougher guess that assumes five times the Plus weekly limit. GPT Live only; helper model not included.",
		plan: "Plan",
		plus: "Plus, $20",
		pro100: "Pro, $100",
		fiveHours: "Five-hour limit",
		week: "Weekly limit",
		fiveHoursNote: (time: string) => `Last 5 hours: ${time} of voice`,
		weekNote: (time: string) => `Last 7 days: ${time} of voice`,
		about: (percent: string) => `about ${percent}`,
		guess: (percent: string) => `roughly ${percent}`,
		noLimit: "No five-hour limit",
		inCall: "Call in progress",
		since: (when: string) => `Since ${when}`,
		byDay: "By day",
		day: "Day",
		callTime: "Call time",
		empty: "No calls yet. First build the Pi Voice app for the Mac: apps/voice-desk/README.md of HyperCarrier says how. Then start a call from its icon in the menu bar.",
	},
});
