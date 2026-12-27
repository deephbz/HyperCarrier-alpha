// The garden as Markdown: what anyone without Pi Roam reads, committed beside the code as garden.md.
import { type Garden, isPart, placed } from "./model.ts";

const MARK: Record<string, string> = { idea: "💭", todo: "○", doing: "●", waiting: "◌", done: "✓", dropped: "✗", assumed: "?", supported: "+", insight: "★", overturned: "✗" };

export function markdown(garden: Garden): string {
	const number = new Map(placed(garden).map((row) => [row.part.id, row.number]));
	const names = (ids: readonly string[]) => ids.map((id) => number.get(id)).join(", ");
	const out = [`# ${garden.title}`, ...(garden.now === null ? [] : [`**Now:** ${garden.now}`])];
	const walk = (body: Garden["body"], depth: number, pick: string | null) => {
		for (const block of body) {
			if (block.kind === "text") out.push(block.text);
			else if (block.kind === "figure") out.push(`*Figure: ${block.title}*`);
			if (!isPart(block)) continue;
			const state = block.kind === "node" ? (pick === null ? block.state : block.id === pick ? "picked" : "not picked") : block.kind === "claim" ? block.standing : block.kind === "choice" ? (block.pick === null ? "open choice" : "chosen") : block.answer === null ? "waits for an answer" : "answered";
			const said = [state === null ? "" : `${MARK[state] ?? ""} ${state}`.trim(), block.needs.length === 0 ? "" : `needs ${names(block.needs)}`, block.waits.length === 0 ? "" : `waits for ${block.waits.join(", ")}`, block.checked === null ? "" : `checked ${block.checked}`].filter(Boolean).join(" · ");
			out.push(`${"#".repeat(Math.min(depth + 2, 6))} ${number.get(block.id)} ${block.title}${said === "" ? "" : ` (${said})`}`);
			if (block.kind === "ask") {
				if (block.options.length > 0) out.push(block.options.map((one) => `- **${one.label ?? one.name}**${one.name === block.suggest ? " (suggested)" : ""}${one.gain ? `: ${one.gain}` : ""}${one.cost ? ` Cost: ${one.cost}` : ""}`).join("\n"));
				if (block.answer !== null) out.push(`**Answer:** ${block.answer}`);
			}
			walk(block.body, depth + 1, block.kind === "choice" ? block.pick : null);
			if (block.from.length > 0) out.push(`From: ${block.from.join("; ")}`);
		}
	};
	walk(garden.body, 0, null);
	return `${out.join("\n\n")}\n`;
}
