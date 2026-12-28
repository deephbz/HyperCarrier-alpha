import { groundsPlugin } from "./plugin.ts";
import { texts } from "./texts.ts";

export const messages = groundsPlugin.messages({
	en: {
		app: "Grounds",
		open: "Open Grounds",
		kindTitle: "Grounds",
		view: "Grounds",
		tickRead: "Read",
		tickWrite: "Write",
		tickKeep: "Keep",
		...texts,
	},
});
