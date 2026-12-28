// The same as Markdown, for a person without Pi Roam.
import { type Area, DO, type Entry, type Item, type Rule, type Said } from "../contract.ts";
import { meta } from "./change.ts";
import { isOpen } from "./look.ts";
import { type Records, Step } from "./step.ts";

const SAY = { go: "in progress", oth: "waiting on others", stop: "resting", idea: "an idea, or not clear" } as const;
const line = (text: string) => text.replace(/\s*\n\s*/g, " ").trim();

export function markdown(facts: Records, hand: Records): string {
	const f = new Step(facts), h = new Step(hand), out = [`# ${line(meta(facts).title)}`, "", `As of ${meta(facts).updated}, change ${meta(facts).rev}.`];
	const open = f.of<Entry>("entry").filter(([id, entry]) => isOpen(entry, h.get<Said>(`said:${id}`))).sort(([, a], [, b]) => ((a.by ?? "9") < (b.by ?? "9") ? -1 : 1));
	if (open.length > 0) out.push("", "## Waits for you", "", ...open.flatMap(([, entry]) => [`- **${line(entry.title)}**${entry.by === undefined ? "" : `, by ${entry.by}`}`, ...(entry.options ?? []).map((option) => `  - ${line(option.name)}${entry.suggest?.includes(option.name) ? " (suggested)" : ""}: ${line(option.gain)} Cost: ${line(option.cost)}`), ...(entry.kind === "do" && entry.how !== undefined ? [`  - ${line(entry.how)}`] : [])]));
	const items = f.of<Item>("item").sort(([, a], [, b]) => a.n - b.n);
	for (const [id, area] of f.of<Area>("area").sort(([, a], [, b]) => a.row - b.row || a.col - b.col)) {
		out.push("", `## ${line(area.name)}`, ...(area.line === undefined ? [] : ["", line(area.line)]));
		const here = items.filter(([, item]) => item.area === id);
		if (here.length > 0) out.push("", ...here.flatMap(([, item]) => [
			`- **${line(item.title)}**: ${SAY[item.state]}${item.due === undefined ? "" : `, ${item.due}`}`,
			...(item.purpose === undefined ? [] : [`  - For: ${line(item.purpose)}`]), ...(item.next === undefined ? [] : [`  - Next: ${line(item.next)}`]),
			...(item.story ?? []).slice(0, 10).map(([day, text]) => `  - ${day}: ${line(text)}`),
		]));
	}
	const rules = f.of<Rule>("rule").sort(([, a], [, b]) => a.n - b.n);
	if (rules.length > 0) out.push("", "## Your rules", "", ...rules.map(([, rule]) => `- ${rule.date}, ${rule.by}: ${line(rule.words)}`));
	const said = h.of<Said>("said").filter(([id, one]) => one.option !== undefined && f.has(`entry:${id}`));
	if (said.length > 0) out.push("", "## Your answers", "", ...said.map(([id, one]) => `- ${line(f.get<Entry>(`entry:${id}`)!.title)}: ${line(one.option === DO.later ? "later" : one.option!)}${one.words === undefined ? "" : `. ${line(one.words)}`}`));
	return `${out.join("\n")}\n`;
}
