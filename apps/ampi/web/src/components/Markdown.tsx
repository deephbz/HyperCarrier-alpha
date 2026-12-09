import { Marked } from "marked";
import { memo, useMemo } from "react";

function escape(text: string): string {
	return text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

// Model output is untrusted: raw HTML renders as text, and only http(s)/mailto links survive.
const marked = new Marked({
	gfm: true,
	breaks: false,
	renderer: {
		html({ text }) {
			return escape(text);
		},
		link({ href, text }) {
			const safe = /^(https?:|mailto:)/i.test(href) ? href : "#";
			return `<a href="${escape(safe)}" target="_blank" rel="noreferrer">${text}</a>`;
		},
		image({ text }) {
			return escape(`[image: ${text}]`);
		},
	},
});

// Parsed HTML outlives the component: returning to a Session reuses it instead of parsing again (latency budget, D15).
// Bounded by both entry count and total characters so large thinking blocks or streaming prefixes never bloat heap.
const cache = new Map<string, string>();
const CACHE_LIMIT = 4000;
const CACHE_MAX_CHARS = 2_000_000;
const CACHE_ENTRY_MAX_CHARS = 32_768;
let cacheChars = 0;

function render(text: string, noCache = false): string {
	if (noCache || text.length > CACHE_ENTRY_MAX_CHARS) return marked.parse(text, { async: false }) as string;
	let html = cache.get(text);
	if (html === undefined) {
		html = marked.parse(text, { async: false }) as string;
		const cost = text.length + html.length;
		if (cost <= CACHE_MAX_CHARS) {
			while (cache.size >= CACHE_LIMIT || cacheChars + cost > CACHE_MAX_CHARS) {
				const oldest = cache.keys().next().value;
				if (oldest === undefined) break;
				const oldHtml = cache.get(oldest)!;
				cacheChars -= oldest.length + oldHtml.length;
				cache.delete(oldest);
			}
			cache.set(text, html);
			cacheChars += cost;
		}
	}
	return html;
}

export const Markdown = memo(function Markdown({ text, className, noCache = false }: { text: string; className?: string; noCache?: boolean }) {
	const html = useMemo(() => render(text, noCache), [text, noCache]);
	return <div className={`md ${className ?? ""}`} dangerouslySetInnerHTML={{ __html: html }} />;
});
