// Text into the page's HTML. Everything a person or an agent wrote passes `esc`; a link's address is copied by a press,
// never opened, because what stands here may have been read on a hostile page.
export const esc = (text: unknown) =>
	String(text ?? "").replace(/[&<>"]/g, (sign) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[sign] as string);

/** What a press does (`actions.ts`), with what, and the name focus is kept by. */
export const press = (does: string, what?: string | number, focus?: string) =>
	`data-a="${does}"${what === undefined ? "" : ` data-v="${esc(what)}"`} data-f="${esc(focus ?? `${does}:${what ?? ""}`)}"`;

export const linked = (text: string) =>
	text.split(/(https:\/\/[^\s，。；）)]+)/).map((part, n) => (n % 2 === 0 ? esc(part) : `<button class="lnk" ${press("copy-ref", part)}>${esc(part.replace("https://", ""))}</button>`)).join("");

const inline = (text: string) =>
	esc(text)
		.replace(/`([^`]+)`/g, "<code>$1</code>")
		.replace(/\*\*(.+?)\*\*/g, "<b>$1</b>")
		.replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)|(https?:\/\/[^\s，。；）)<]+)/g, (_all, name: string, url: string, bare: string) =>
			`<button class="lnk" data-a="copy-ref" data-v="${url ?? bare}">${name ?? bare.replace(/^https?:\/\//, "")}</button>`);

const LIST = /^\s*([-*]|\d+\.)\s/;
const cells = (line: string) => line.trim().replace(/^\||\|$/g, "").split("|").map((cell) => cell.trim());

/** Enough Markdown for a brief: headings, lists, tables, code, bold, links. */
export function markdown(source: string): string {
	const lines = source.replace(/^---\n[\s\S]*?\n---\n/, "").split("\n");
	let html = "";
	let i = 0;
	while (i < lines.length) {
		const line = lines[i]!;
		const heading = /^#+\s+(.*)/.exec(line);
		if (line.trim() === "") i++;
		else if (line.startsWith("```")) {
			const close = lines.findIndex((other, n) => n > i && other.startsWith("```"));
			const end = close < 0 ? lines.length : close;
			html += `<pre>${esc(lines.slice(i + 1, end).join("\n"))}</pre>`;
			i = end + 1;
		} else if (heading) {
			html += `<h4>${inline(heading[1]!)}</h4>`;
			i++;
		} else if (line.trim().startsWith("|")) {
			let rows = "";
			for (; lines[i]?.trim().startsWith("|"); i++) {
				if (/^[\s|:-]+$/.test(lines[i]!)) continue;
				const tag = rows === "" ? "th" : "td";
				rows += `<tr>${cells(lines[i]!).map((cell) => `<${tag}>${inline(cell)}</${tag}>`).join("")}</tr>`;
			}
			html += `<div class="wide2"><table>${rows}</table></div>`;
		} else if (LIST.test(line)) {
			const tag = /^\s*\d/.test(line) ? "ol" : "ul";
			let rows = "";
			for (; i < lines.length && LIST.test(lines[i]!); i++) {
				let row = lines[i]!.replace(LIST, "");
				while (/^\s{2,}\S/.test(lines[i + 1] ?? "") && !LIST.test(lines[i + 1]!)) row += ` ${lines[++i]!.trim()}`;
				rows += `<li>${inline(row)}</li>`;
			}
			html += `<${tag}>${rows}</${tag}>`;
		} else {
			let text = line.replace(/^>\s?/, "");
			while (lines[++i]?.trim() && !/^(#|\||```|\s*([-*]|\d+\.)\s)/.test(lines[i]!)) text += ` ${lines[i]!.replace(/^>\s?/, "")}`;
			html += `<p>${inline(text)}</p>`;
		}
	}
	return html;
}
