// The garden's code: read once with a JSX parser, so that every part and every text knows where it stands. A person's
// tick or edit is then a splice of exactly that place, and the rest of the file stays as the agent wrote it.
import { jsx, Parser } from "../vendor/jsx-parser.js";
import type { At } from "./model.ts";

/** Said to the agent: what is wrong, and where. */
export class GardenError extends Error {}

type Tree = { type: string; start: number; end: number; loc: { start: { line: number } }; [key: string]: unknown };
const JSX = Parser.extend(jsx());

function parsed(source: string): Tree {
	try {
		return JSX.parse(source, { ecmaVersion: "latest", sourceType: "module", locations: true }) as unknown as Tree;
	} catch (error) {
		const { message } = error as Error;
		throw new GardenError(`garden.jsx does not parse: ${message}. In text write &lt; &gt; &#123; &#125; for < > { }.`);
	}
}

const isTree = (value: unknown): value is Tree => typeof value === "object" && value !== null && typeof (value as Tree).type === "string";
const childrenOf = (tree: Tree) => Object.values(tree).flatMap((value) => (Array.isArray(value) ? value : [value])).filter(isTree);

const atOf = ({ start, end, loc }: Tree): At => ({ start, end, line: loc.start.line });

/** The function body that builds the garden, plain JavaScript: `h(type, props, at, children)` and `t(text, at)`. */
export function compiled(source: string): string {
	const program = parsed(source) as Tree & { body: Tree[] };
	const code = (tree: Tree): string => {
		if (tree.type === "JSXElement" || tree.type === "JSXFragment") return element(tree);
		// Everything but JSX stays as written, its JSX inside replaced.
		let out = "";
		let from = tree.start;
		for (const child of childrenOf(tree).sort((a, b) => a.start - b.start)) {
			// `{ n }` names one place as key and as value.
			if (child.start < from) continue;
			out += source.slice(from, child.start) + code(child);
			from = child.end;
		}
		return out + source.slice(from, tree.end);
	};
	const nameOf = (name: Tree): string => {
		if (name.type !== "JSXIdentifier") throw new GardenError(`line ${name.loc.start.line}: use a plain name in <${source.slice(name.start, name.end)}>`);
		const text = String(name.name);
		return /^[A-Z]/.test(text) ? text : JSON.stringify(text);
	};
	const element = (tree: Tree): string => {
		const opening = tree.openingElement as (Tree & { name: Tree; attributes: Tree[] }) | undefined;
		const props = (opening?.attributes ?? []).map((attribute) => {
			if (attribute.type === "JSXSpreadAttribute") return `...(${code(attribute.argument as Tree)})`;
			const value = attribute.value as Tree | null;
			const key = JSON.stringify(String((attribute.name as Tree).name));
			if (value === null) return `${key}: true`;
			return `${key}: ${value.type === "JSXExpressionContainer" ? `(${code(value.expression as Tree)})` : value.type === "Literal" ? JSON.stringify(value.value) : code(value)}`;
		});
		const children = (tree.children as Tree[]).flatMap((child) => {
			if (child.type === "JSXText") return [`t(${JSON.stringify(child.value)}, ${JSON.stringify(atOf(child))})`];
			if (child.type === "JSXExpressionContainer") {
				const expression = child.expression as Tree;
				return expression.type === "JSXEmptyExpression" ? [] : [`(${code(expression)})`];
			}
			return [code(child)];
		});
		const type = opening === undefined ? "null" : nameOf(opening.name);
		return `h(${type}, {${props.join(", ")}}, ${JSON.stringify(atOf(tree))}, [${children.join(", ")}])`;
	};
	let result: string | undefined;
	const lines = program.body.map((statement) => {
		if (statement.type === "ImportDeclaration")
			throw new GardenError(`line ${statement.loc.start.line}: a garden imports nothing; its parts are already there`);
		if (statement.type === "ExportDefaultDeclaration") {
			result = `return (${code(statement.declaration as Tree)});`;
			return result;
		}
		if (statement.type.startsWith("Export")) throw new GardenError(`line ${statement.loc.start.line}: only \`export default <Garden …>\``);
		return code(statement);
	});
	if (result === undefined) throw new GardenError("garden.jsx needs `export default <Garden title=…>…</Garden>`");
	return lines.join("\n");
}

function elementAt(source: string, start: number): Tree {
	let found: Tree | undefined;
	const walk = (tree: Tree) => {
		if (tree.type === "JSXElement" && tree.start === start) found = tree;
		else for (const child of childrenOf(tree)) walk(child);
	};
	walk(parsed(source));
	if (found === undefined) throw new GardenError("that place in the garden's code has moved");
	return found;
}

/** `source` with attribute `name` of the element at `start` set to `value`, or gone for `null`. */
export function withAttribute(source: string, start: number, name: string, value: string | null): string {
	const opening = elementAt(source, start).openingElement as Tree & { name: Tree; attributes: Tree[] };
	const attribute = opening.attributes.find((one) => one.type === "JSXAttribute" && (one.name as Tree).name === name);
	const text = value === null ? "" : ` ${name}=${/["\\\n&]/.test(value) ? `{${JSON.stringify(value)}}` : `"${value}"`}`;
	if (attribute === undefined) return source.slice(0, opening.name.end) + text + source.slice(opening.name.end);
	let from = attribute.start;
	while (/\s/.test(source[from - 1]!)) from--;
	return source.slice(0, from) + text + source.slice(attribute.end);
}

/** The text between two tags as Markdown: its own indentation gone, its line breaks kept. */
export function dedented(raw: string): string {
	const lines = raw.replaceAll("\t", "    ").split("\n");
	const rest = lines.slice(1).filter((line) => line.trim() !== "");
	const indent = Math.min(...rest.map((line) => line.length - line.trimStart().length));
	return [lines[0]!.trimStart(), ...lines.slice(1).map((line) => line.slice(Number.isFinite(indent) ? indent : 0))].join("\n").trim();
}

const escaped = (text: string) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll("{", "&#123;").replaceAll("}", "&#125;");

/** `source` with the text at `at` replaced by `text`, in the place's own indentation. */
export function withText(source: string, at: At, text: string): string {
	const raw = source.slice(at.start, at.end);
	const before = /^\s*/.exec(raw)![0];
	const after = /\s*$/.exec(raw)![0];
	const indent = before.includes("\n") ? before.slice(before.lastIndexOf("\n") + 1) : "";
	const body = escaped(text.trim()).split("\n").map((line, i) => (i === 0 || line === "" ? line : indent + line)).join("\n");
	return source.slice(0, at.start) + before + body + (raw.trim() === "" ? "" : after) + source.slice(at.end);
}
