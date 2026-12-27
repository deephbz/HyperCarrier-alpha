// ampi-text-v1: plain text in reading order. Block numbers are one-based;
// selections index the returned strings, never the source markup.
export type Passage = {
	kind: "heading" | "paragraph" | "cell" | "caption" | "code";
	text: string;
	context?: string;
};

const maxPassages = 512;

function compact(text: string) {
	return text.replace(/[ \t\r\n\f]+/g, " ").trim();
}

function label(value: string) {
	return value.length <= 120 ? value : `${value.slice(0, 119).replace(/[\uD800-\uDBFF]$/, "")}…`;
}

// Rectangular tables only. Row and column numbers also distinguish duplicate labels.
function table(out: Passage[], rows: string[][], hasHeaders: boolean) {
	const headers = hasHeaders ? rows[0] : undefined;
	for (const [r, row] of rows.entries()) {
		if (row.length !== rows[0].length || row.length > 64) throw new Error("Unsupported table");
		for (const [c, text] of row.entries()) {
			if (!text) continue;
			if (out.length >= maxPassages) throw new Error("Too many cells");
			const column = r && headers?.[c] ? `: ${label(headers[c])}` : "";
			const first = c && row[0] ? `: ${label(row[0])}` : "";
			out.push({ kind: "cell", text, context: `Row ${r + 1}${first} · Column ${c + 1}${column}` });
		}
	}
}

const omit = new Set([
	"title",
	"script",
	"style",
	"template",
	"noscript",
	"iframe",
	"object",
	"embed",
	"svg",
	"math",
	"canvas",
	"audio",
	"video",
	"img",
	"textarea",
	"select",
	"button",
	"input",
	"form",
	"datalist",
]);
const blocks = new Set([
	"article",
	"aside",
	"blockquote",
	"div",
	"dl",
	"dt",
	"dd",
	"figure",
	"footer",
	"header",
	"hr",
	"li",
	"main",
	"nav",
	"ol",
	"p",
	"section",
	"summary",
	"ul",
	"details",
]);

function html(source: string, out: Passage[]) {
	// Bound parser work before allocating a tree. The template and its contents
	// stay in documents without browsing contexts. Only strings leave this scope.
	if (source.split("<", 2049).length > 2048) return;
	if (typeof document === "undefined") return;
	const detached = document.implementation.createHTMLDocument("");
	const template = detached.createElement("template");
	if (detached.defaultView || template.content.ownerDocument.defaultView) return;
	template.innerHTML = source;

	let remaining = 4096;
	let buffer = "";
	function readTable(grid: HTMLTableElement, depth: number) {
		if (grid.querySelector("table,[rowspan],[colspan],[hidden],[aria-hidden=true]")) throw new Error("Complex table");
		if (grid.caption) {
			walk(grid.caption, depth + 1, "caption");
			flush("caption");
		}
		const rows = Array.from(grid.rows, (row) =>
			Array.from(row.cells, (cell) => {
				walk(cell, depth + 1, "cell");
				const text = compact(buffer);
				buffer = "";
				return text;
			}),
		);
		table(out, rows, !!grid.rows[0]?.querySelector("th") || !!grid.tHead);
	}

	function walk(parent: Node, depth: number, kind: Passage["kind"]) {
		if (depth > 48) throw new Error("Too deep");
		for (const child of parent.childNodes) {
			if (--remaining < 0) throw new Error("Too many nodes");
			if (child.nodeType === 3) buffer += child.nodeValue;
			if (child.nodeType !== 1) continue;
			const element = child as Element;
			const tag = element.localName;
			if (omit.has(tag) || element.hasAttribute("hidden") || element.getAttribute("aria-hidden") === "true") continue;
			if (tag === "br") buffer += "\n";
			if (tag === "table") {
				flush(kind);
				readTable(element as HTMLTableElement, depth);
				continue;
			}
			const role = /^h[1-6]$/.test(tag)
				? "heading"
				: tag === "figcaption"
					? "caption"
					: tag === "pre"
						? "code"
						: undefined;
			if (!role && !blocks.has(tag)) {
				walk(element, depth + 1, kind);
			} else if (kind !== "paragraph") {
				buffer += " ";
				walk(element, depth + 1, kind);
				buffer += " ";
			} else {
				flush(kind);
				walk(element, depth + 1, role ?? kind);
				flush(role ?? kind);
			}
		}
	}
	function flush(kind: Passage["kind"]) {
		const text = kind === "code" ? buffer : compact(buffer);
		if (text.trim()) out.push({ kind, text });
		buffer = "";
	}
	walk(template.content, 0, "paragraph");
	flush("paragraph");
}

// Static Markdown subset. Leave unfamiliar punctuation literal. Never resolve links.
function inline(line: string) {
	if (/<\/?[a-z!]/i.test(line)) throw new Error("Embedded markup or data");
	return compact(
		line.replace(
			/`([^`]+)`|(!?)\[([^[\]]*)\]\([^()]*\)|(\*\*|__|~~|\*|\b_)([^*_~]+)\4/g,
			(_, code, image, link, _marker, body) => code ?? (image ? "" : (link ?? body)),
		),
	);
}

function columns(line: string) {
	if (line.includes("\\|") || line.includes("`")) throw new Error("Ambiguous cell boundary");
	return line
		.trim()
		.replace(/^\||\|$/g, "")
		.split("|")
		.map((cell) => cell.trim());
}

function markdown(source: string, out: Passage[]) {
	if (/data:image\//i.test(source)) return;
	const lines = source.replace(/\r\n?/g, "\n").split("\n");
	if (lines.length > 4096 || lines.some((line) => line.length > 4096)) return;
	let paragraph: string[] = [];
	function flush() {
		const text = paragraph.filter(Boolean).join(" ");
		if (text) out.push({ kind: "paragraph", text });
		paragraph = [];
	}
	for (let i = 0; i < lines.length; i++) {
		const line = lines[i].trim();
		const heading = /^#{1,6}\s+(.+)$/.exec(line);
		if (!line) flush();
		else if (heading) {
			flush();
			const text = inline(heading[1]);
			if (text) out.push({ kind: "heading", text });
		} else if (line.startsWith("```") || line.startsWith("~~~")) {
			flush();
			const begin = i + 1;
			i = begin;
			while (i < lines.length && lines[i].trim() !== line.slice(0, 3)) i++;
			if (i === lines.length) throw new Error("Open fence");
			const text = lines.slice(begin, i).join("\n");
			if (text.trim()) out.push({ kind: "code", text });
		} else if (
			line.includes("|") &&
			lines[i + 1]?.includes("|") &&
			/^[|:\s-]+$/.test(lines[i + 1]) &&
			columns(lines[i + 1]).every((s) => /^:?-+:?$/.test(s))
		) {
			flush();
			const rows = [columns(line).map(inline)];
			if (rows[0].length !== columns(lines[++i]).length) throw new Error("Bad divider");
			while (lines[i + 1]?.includes("|")) rows.push(columns(lines[++i]).map(inline));
			table(out, rows, true);
		} else paragraph.push(inline(line));
	}
	flush();
}

export function passages(source: string, format: "html" | "markdown"): Passage[] | undefined {
	if (!source || source.length > 128 * 1024 || source.includes("\0")) return;
	const out: Passage[] = [];
	try {
		if (format === "html") html(source, out);
		else if (format === "markdown") markdown(source, out);
		if (out.length && out.length <= maxPassages) return out;
	} catch {
		// Missing DOM, rejected HTML sinks and unsupported input all fall back to source.
	}
}
