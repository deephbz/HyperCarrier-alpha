// Runs a garden's code once, locked in: a Node process with no file, network, child process or environment, two seconds
// and 128 MB. What comes back is JSON, checked part by part here: the code's word is never taken for a shape.
import { spawn } from "node:child_process";
import { type At, type Block, type Garden, type Option, type Part, type Shape, STANDINGS, STATES, placed } from "./model.ts";
import { compiled, dedented, GardenError } from "./source.ts";

const TIME_MS = 2_000;
const OUT_MAX = 1024 * 1024;
export const SOURCE_MAX = 256 * 1024;
const COMMON = ["id", "title", "needs", "waits", "from", "checked"];
const PARTS = ["Garden", "Node", "Choice", "Claim", "Ask", "Figure"];

// The child: builds plain objects, calls the garden's own functions, prints JSON.
const CHILD = `
const PARTS = ${JSON.stringify(PARTS)};
const t = (text, at) => ({ $: "text", text, at });
const h = (type, props, at, children) => typeof type === "function" ? type({ ...props, children }) : { $: "el", type: type?.name ?? type, props, at, children };
let source = ""; process.stdin.setEncoding("utf8");
for await (const part of process.stdin) source += part;
const names = PARTS.map((name) => ({ name }));
try {
	const tree = new Function("h", "t", ...PARTS, '"use strict";' + source)(h, t, ...names);
	process.stdout.write(JSON.stringify({ tree }));
} catch (error) { process.stdout.write(JSON.stringify({ error: String(error && error.message || error).slice(0, 500) })); }
`;

type Raw = { $: "text"; text: string; at: At } | { $: "el"; type: string | null; props: Record<string, unknown>; at: At; children: unknown[] };

function inChild(code: string): Promise<unknown> {
	return new Promise((resolve, reject) => {
		const child = spawn(process.execPath, ["--permission", "--max-old-space-size=128", "--input-type=module", "-e", CHILD], { env: {}, stdio: ["pipe", "pipe", "pipe"] });
		let out = "";
		let err = "";
		const timer = setTimeout(() => {
			child.kill("SIGKILL");
			reject(new GardenError(`the garden's code ran longer than ${TIME_MS / 1000} s`));
		}, TIME_MS);
		child.stdout.setEncoding("utf8").on("data", (part: string) => {
			out += part;
			if (out.length > OUT_MAX) child.kill("SIGKILL");
		});
		child.stderr.setEncoding("utf8").on("data", (part: string) => (err = (err + part).slice(-500)));
		child.on("error", reject);
		child.stdin.on("error", () => {});
		child.on("close", () => {
			clearTimeout(timer);
			if (out.length > OUT_MAX) return reject(new GardenError("the garden is larger than 1 MB"));
			try {
				const said = JSON.parse(out) as { tree?: unknown; error?: string };
				if (said.error !== undefined) reject(new GardenError(`the garden's code failed: ${said.error}`));
				else resolve(said.tree);
			} catch {
				reject(new GardenError(`the garden's code did not finish: ${err.trim().split("\n").at(-1) ?? "stopped"}`));
			}
		});
		child.stdin.end(code);
	});
}

const TAGS = new Set(["svg", "g", "path", "line", "rect", "circle", "ellipse", "polyline", "polygon", "text", "tspan", "title"]);
const ATTRS = new Set("viewBox x y x1 y1 x2 y2 dx dy cx cy r rx ry d points width height transform textAnchor strokeWidth strokeDasharray tone fill opacity".split(" "));
const TONES = new Set(["accent", "good", "warn", "bad", "muted", "plain", "none"]);

/** The words of a figure that start outside its viewBox. What a transform moves is not followed. */
function outside(svg: Shape): string[] {
	const [x, y, width, height] = String(svg.attrs.viewBox ?? "").split(/[\s,]+/).map(Number);
	if (height === undefined || [x, y, width, height].some(Number.isNaN)) return [];
	const walk = (one: Shape | string): string[] => {
		if (typeof one === "string" || one.attrs.transform !== undefined) return [];
		if (one.tag !== "text") return one.children.flatMap(walk);
		const [at, down] = [Number(one.attrs.x ?? 0), Number(one.attrs.y ?? 0)];
		const fits = at >= x! && at <= x! + width! && down > y! && down <= y! + height!;
		return fits ? [] : [one.children.filter((child) => typeof child === "string").join(" ").slice(0, 40)];
	};
	return walk(svg);
}

/** `data`: what the code reads as `data`, facts pulled from where they live, kept beside it as data.json. */
export async function run(source: string, data?: unknown): Promise<Garden> {
	if (Buffer.byteLength(source) > SOURCE_MAX) throw new GardenError("garden.jsx is larger than 256 KB");
	const problems: string[] = [];
	const root = (await inChild(`${data === undefined ? "" : `const data = ${JSON.stringify(data)};`}${compiled(source)}`)) as Raw | null;
	if (root?.$ !== "el" || root.type !== "Garden") throw new GardenError("the default export is not a <Garden>");

	const line = (raw: { at?: At }) => (raw.at === undefined ? "" : `line ${raw.at.line}: `);
	const text = (raw: Raw & { $: "el" }, key: string, need: boolean, max = 200): string | null => {
		const value = raw.props[key];
		if (value === undefined || value === null) {
			if (need) problems.push(`${line(raw)}<${raw.type}> needs ${key}`);
			return null;
		}
		if (typeof value !== "string" || value.trim() === "" || value.length > max) {
			problems.push(`${line(raw)}${key} of <${raw.type}> is text of 1 to ${max} characters`);
			return null;
		}
		return value;
	};
	const oneOf = <T extends string>(raw: Raw & { $: "el" }, key: string, values: readonly T[]): T | null => {
		const value = raw.props[key];
		if (value === undefined) return null;
		if (values.includes(value as T)) return value as T;
		problems.push(`${line(raw)}${key} is one of ${values.join(", ")}`);
		return null;
	};
	const list = (raw: Raw & { $: "el" }, key: string, between = /\s*,\s*/): string[] => {
		const value = raw.props[key];
		if (value === undefined) return [];
		if (typeof value === "string") return value.split(between).filter(Boolean);
		if (Array.isArray(value) && value.every((one) => typeof one === "string")) return value as string[];
		problems.push(`${line(raw)}${key} is a list of texts`);
		return [];
	};
	const known = (raw: Raw & { $: "el" }, keys: readonly string[]) => {
		for (const key of Object.keys(raw.props))
			if (!keys.includes(key)) problems.push(`${line(raw)}<${raw.type}> has no ${key}${/style|class|color/i.test(key) ? ": looks are not a garden's" : ""}`);
	};
	const flat = (children: unknown): unknown[] => (Array.isArray(children) ? children.flatMap(flat) : [children]);

	const shape = (raw: unknown): Shape | string | null => {
		if (typeof raw === "string" || typeof raw === "number") return String(raw);
		const one = raw as Raw;
		if (one?.$ === "text") return one.text.trim() === "" ? null : one.text.trim();
		if (one?.$ !== "el") return null;
		if (one.type === null || !TAGS.has(one.type)) {
			problems.push(`${line(one)}<${one.type}> is no part of a figure`);
			return null;
		}
		const attrs: Record<string, string | number> = {};
		for (const [key, value] of Object.entries(one.props)) {
			const fits = ATTRS.has(key) && (typeof value === "number" || (typeof value === "string" && value.length < 20_000 && /^[\w\s.,()+#%-]*$/.test(value)));
			if (!fits || ((key === "tone" || key === "fill") && !TONES.has(String(value)))) problems.push(`${line(one)}a figure takes no ${key}="${String(value).slice(0, 40)}"; colours are tone="accent|good|warn|bad|muted"`);
			else attrs[key] = value as string | number;
		}
		return { tag: one.type, attrs, children: flat(one.children).map(shape).filter((child) => child !== null) };
	};

	const seen = new Map<number, number>();
	const count = (raw: unknown): void => {
		const one = raw as Raw;
		if (Array.isArray(raw)) raw.forEach(count);
		else if (one?.$ !== undefined) {
			seen.set(one.at.start, (seen.get(one.at.start) ?? 0) + 1);
			if (one.$ === "el") count(one.children);
		}
	};
	count(root);
	/** A place the code runs several times is nobody's to edit alone. */
	const place = (at: At): At | null => (seen.get(at.start) === 1 ? at : null);

	const body = (children: unknown, inFragment = false): Block[] => {
		const out: Block[] = [];
		let words: { text: string; at: At | null }[] = [];
		const close = () => {
			const joined = dedented(words.map((word) => word.text).join(""));
			if (joined !== "") out.push({ kind: "text", text: joined, at: words.length === 1 ? words[0]!.at : null });
			words = [];
		};
		for (const raw of flat(children)) {
			if (raw === null || raw === undefined || typeof raw === "boolean") continue;
			const one = raw as Raw;
			if (typeof raw === "string" || typeof raw === "number") words.push({ text: String(raw), at: null });
			else if (one.$ === "text") words.push({ text: one.text, at: place(one.at) });
			else if (one.$ === "el" && one.type === null) {
				close();
				out.push(...body(one.children, true));
			} else {
				close();
				const made = one.$ === "el" ? block(one) : null;
				if (made !== null) out.push(made);
			}
		}
		close();
		void inFragment;
		return out;
	};

	const block = (raw: Raw & { $: "el" }): Block | null => {
		if (raw.type === "Figure") {
			known(raw, ["title"]);
			const svg = flat(raw.children).map(shape).find((one) => typeof one === "object" && one !== null && one.tag === "svg") as Shape | undefined;
			if (svg === undefined) problems.push(`${line(raw)}<Figure> holds one <svg viewBox=…>`);
			if (svg !== undefined) problems.push(...outside(svg).map((words) => `${line(raw)}"${words}" stands outside the figure's viewBox and is cut off`));
			return svg === undefined ? null : { kind: "figure", title: text(raw, "title", true) ?? "", svg };
		}
		const id = raw.props.id;
		if (typeof id !== "string" || !/^[a-z0-9][a-z0-9-]{0,47}$/.test(id)) {
			problems.push(PARTS.includes(String(raw.type)) ? `${line(raw)}<${raw.type}> needs an id of a-z, 0-9 and -` : `${line(raw)}<${raw.type}> is no garden part; write text as Markdown`);
			return null;
		}
		const day = (key: string): string | null => {
			const value = text(raw, key, false);
			if (value !== null && !/^\d{4}-\d\d-\d\d$/.test(value)) problems.push(`${line(raw)}${key} is a day, YYYY-MM-DD`);
			return value;
		};
		const common = { id, title: text(raw, "title", true) ?? "", needs: list(raw, "needs"), waits: list(raw, "waits"), from: list(raw, "from", /\s*;\s*/), checked: day("checked"), at: place(raw.at), body: body(raw.children) };
		if (raw.type === "Node") {
			known(raw, [...COMMON, "state"]);
			return { kind: "node", ...common, state: oneOf(raw, "state", STATES) };
		}
		if (raw.type === "Choice") {
			known(raw, [...COMMON, "pick"]);
			const pick = text(raw, "pick", false);
			if (pick !== null && !common.body.some((one) => one.kind === "node" && one.id === pick)) problems.push(`${line(raw)}pick="${pick}" is none of its nodes`);
			return { kind: "choice", ...common, pick };
		}
		if (raw.type === "Claim") {
			known(raw, [...COMMON, "standing"]);
			return { kind: "claim", ...common, standing: oneOf(raw, "standing", STANDINGS) ?? "assumed" };
		}
		if (raw.type === "Ask") {
			known(raw, [...COMMON, "options", "suggest", "by", "answer", "ref"]);
			const options = (Array.isArray(raw.props.options) ? raw.props.options : []).map((one: unknown): Option => {
				const { name, label, gain, cost } = (typeof one === "string" ? { name: one } : (one ?? {})) as Record<string, unknown>;
				if (typeof name !== "string") problems.push(`${line(raw)}an option is "name" or { name, label, gain, cost }`);
				return { name: String(name), ...(typeof label === "string" ? { label } : {}), ...(typeof gain === "string" ? { gain } : {}), ...(typeof cost === "string" ? { cost } : {}) };
			});
			const suggest = text(raw, "suggest", false);
			if (suggest !== null && !options.some((one) => one.name === suggest)) problems.push(`${line(raw)}suggest="${suggest}" is none of its options`);
			const by = day("by");
			return { kind: "ask", ...common, options, suggest, by, answer: text(raw, "answer", false, 1_000), ref: text(raw, "ref", false) };
		}
		problems.push(`${line(raw)}<${raw.type}> is no garden part; write text as Markdown`);
		return null;
	};

	known(root, ["title", "now"]);
	const garden: Garden = { title: text(root, "title", true, 120) ?? "", now: text(root, "now", false, 200), body: body(root.children) };

	const ids = new Set<string>();
	const all = placed(garden).map(({ part }) => part);
	for (const { id } of all) {
		if (ids.has(id)) problems.push(`id "${id}" is there twice`);
		ids.add(id);
	}
	for (const { id, needs } of all) for (const need of needs) if (!ids.has(need)) problems.push(`"${id}" needs "${need}", which is not there`);
	const loop = cycle(all);
	if (loop !== null) problems.push(`these wait for each other: ${loop.join(" → ")}`);
	if (problems.length > 0) throw new GardenError(problems.slice(0, 12).join("\n"));
	return garden;
}

function cycle(all: readonly Part[]): string[] | null {
	const needs = new Map(all.map((part) => [part.id, part.needs]));
	const state = new Map<string, "open" | "clear">();
	const path: string[] = [];
	const visit = (id: string): string[] | null => {
		if (state.get(id) === "clear") return null;
		if (state.get(id) === "open") return [...path.slice(path.indexOf(id)), id];
		state.set(id, "open");
		path.push(id);
		for (const need of needs.get(id) ?? []) {
			const found = visit(need);
			if (found !== null) return found;
		}
		path.pop();
		state.set(id, "clear");
		return null;
	};
	for (const { id } of all) {
		const found = visit(id);
		if (found !== null) return found;
	}
	return null;
}
