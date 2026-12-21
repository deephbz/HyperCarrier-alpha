import "./bound.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import ts from "typescript";
import { modelLabel } from "../web/src/model-label.ts";
import { COMPOSER_BUSY_HINT, COMPOSER_SHORTCUTS, composerHint, composerSubmission, composing, freshPress } from "../web/src/composer-keys.ts";

test("compact model labels preserve the HUD identity and omit unsupported effort", () => {
 for (const [model, expected] of [
  ["anthropic/claude-opus-5-5", "opus-5.5"],
  ["anthropic/claude-3-5-sonnet-20241022", "sonnet-3.5"],
  ["anthropic/claude-sonnet-4-5-20250929", "sonnet-4.5"],
  ["provider/claude-haiku-3-5-2025-09-29", "haiku-3.5"],
  ["provider/claude-opus-5-5-latest", "opus-5.5"],
  ["openai/gpt-5", "gpt-5"],
  ["provider/abcdefghijklmnopqrst", "abcdefghijklmnopqr…"],
 ]) {
  assert.equal(modelLabel(model!), expected);
  assert.equal(modelLabel(model!, "high", ["off", "high"]), expected + " · high");
  assert.equal(modelLabel(model!, "high", ["off"]), expected);
 }
});

function source(name: string, dir = "components") {
	return ts.createSourceFile(name, readFileSync(new URL(`../web/src/${dir}/${name}.tsx`, import.meta.url), "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
}
function find(node: ts.Node, predicate: (node: ts.Node) => boolean): ts.Node | undefined {
	if (predicate(node)) return node;
	return ts.forEachChild(node, (child) => find(child, predicate));
}
// Run the shipped JSX expressions. This catches a component that bypasses the
// shared key contract, without mounting unrelated hub and model controls.
function evaluate(expression: ts.Node, bindings: Record<string, unknown>) {
	const code = ts.transpileModule(`const value = ${expression.getText()};`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
	return new Function(...Object.keys(bindings), `${code}\nreturn value;`)(...Object.values(bindings));
}

test("composer help and busy hint match submission keys; newline and IME input never submit", () => {
	const composer = source("Composer"), dialogs = source("Dialogs");
	const textarea = find(composer, (n) => ts.isJsxSelfClosingElement(n) && n.tagName.getText() === "textarea") as ts.JsxSelfClosingElement;
	assert.ok(textarea, "composer textarea exists");
	const attribute = (name: string) => {
		const attr = textarea.attributes.properties.find((n) => ts.isJsxAttribute(n) && n.name.getText() === name) as ts.JsxAttribute;
		return (attr.initializer as ts.JsxExpression).expression!;
	};
	const dialogSource = readFileSync(new URL("../web/src/components/Dialogs.tsx", import.meta.url), "utf8");
	assert.match(dialogSource, /KEYMAP\.filter\(\(binding\) => binding\.region === region && \(keyAvailable\(binding\) \|\| binding\.context\)\)/);
	assert.match(dialogSource, /COMPOSER_KEYS\.map\(/);
	assert.deepEqual(COMPOSER_SHORTCUTS.filter(([key]) => key.includes("Enter")), [
		["Enter", "Send, or steer while the agent works"], ["Alt+Enter", "Queue a follow-up"], ["Shift+Enter", "New line"],
	]);
	const placeholder = textarea.attributes.properties.find((n) => ts.isJsxAttribute(n) && n.name.getText() === "placeholder") as ts.JsxAttribute;
	assert.equal((placeholder.initializer as ts.StringLiteral).text,"Message the agent…","the default field shows no instructions");
	assert.match(composer.text,/ComposerHelp hint=\{composerHint\(/,"the help control owns the full hint");
	assert.equal(COMPOSER_BUSY_HINT, "Steer now (Enter) or queue a follow-up (Alt+Enter). Esc interrupts.");
	for (const [modifiers, expected] of [
		[{}, "steer"], [{ altKey: true }, "followUp"], [{ shiftKey: true }, null],
		[{ altKey: true, shiftKey: true }, null], [{ isComposing: true }, null], [{ keyCode: 229 }, null],
		[{ ctrlKey: true }, "steer"], [{ metaKey: true }, "steer"],
	] as const) {
		const sent: string[] = []; let prevented = false;
		const handler = evaluate(attribute("onKeyDown"), { composerSubmission, matches: [], send: (mode: string) => sent.push(mode) });
		handler({ key: "Enter", altKey: false, shiftKey: false, ...modifiers, nativeEvent: { isComposing: "isComposing" in modifiers, keyCode: "keyCode" in modifiers ? 229 : 13 }, preventDefault: () => { prevented = true; } });
		assert.deepEqual(sent, expected ? [expected] : [], JSON.stringify(modifiers));
		assert.equal(prevented, expected !== null, JSON.stringify(modifiers));
	}
});

// A held key auto-repeats into whichever field focus reaches: Restore, a quote, or a palette command moves focus on
// keydown and hands the rest of its press to that field (adversarial-restore holds Enter on Restore). Every field
// that sends on a key sends on the fresh press and never on a repeat.
test("every field that sends on a key sends only on a fresh press", () => {
	const keyDown = (file: ts.SourceFile, label?: string) => {
		const field = find(file, (n) => ts.isJsxSelfClosingElement(n) && n.tagName.getText() === "textarea" && (!label || n.attributes.getText().includes(`aria-label="${label}"`))) as ts.JsxSelfClosingElement;
		assert.ok(field, `${file.fileName} has the field`);
		const attr = field.attributes.properties.find((n) => ts.isJsxAttribute(n) && n.name.getText() === "onKeyDown") as ts.JsxAttribute;
		return (attr.initializer as ts.JsxExpression).expression!;
	};
	const fields = [
		{ name: "Composer", handler: keyDown(source("Composer")), call: "send", chord: {} },
		{ name: "new Pi agent (PiDialogs)", handler: keyDown(source("PiDialogs"), "First message"), call: "create", chord: { ctrlKey: true } },
		{ name: "Rarebit ask", handler: keyDown(source("View", "views/rarebit")), call: "ask", chord: {} },
	];
	for (const { name, handler, call, chord } of fields) for (const repeat of [false, true]) {
		const calls: unknown[] = []; let prevented = false;
		const run = evaluate(handler, { composerSubmission, freshPress, composing, matches: [], [call]: (...args: unknown[]) => calls.push(args) });
		run({ key: "Enter", altKey: false, shiftKey: false, metaKey: false, ctrlKey: false, ...chord, repeat, nativeEvent: { repeat, isComposing: false }, preventDefault: () => { prevented = true; } });
		assert.equal(calls.length, repeat ? 0 : 1, `${name}: ${repeat ? "a repeat sends" : "a fresh press does not send"}`);
		if (name === "Composer" || name === "Rarebit ask") assert.equal(prevented, true, `${name}: a held Enter adds a new line`);
	}
	// WebKit (AmPi.app) ends an IME composition before the Enter that commits it: that keydown has isComposing false
	// and keyCode 229. Chrome marks it isComposing. Neither commit key sends.
	for (const { name, handler, call, chord } of fields) for (const ime of [{ isComposing: true, keyCode: 229 }, { isComposing: false, keyCode: 229 }]) {
		const calls: unknown[] = [];
		const run = evaluate(handler, { composerSubmission, freshPress, composing, matches: [], [call]: (...args: unknown[]) => calls.push(args) });
		run({ key: "Enter", altKey: false, shiftKey: false, metaKey: false, ctrlKey: false, ...chord, repeat: false, keyCode: ime.keyCode, nativeEvent: { repeat: false, ...ime }, preventDefault: () => {} });
		assert.equal(calls.length, 0, `${name}: the Enter that commits IME input (${JSON.stringify(ime)}) sends`);
	}
});

test("the empty composer's hint: a desktop keeps the full text; a touch device gets a short one that names the box", () => {
	const hint = (touch: boolean, busy: boolean, control: boolean, images = false) => composerHint({ busy, control, images, touch });
	assert.equal(hint(false, true, true), COMPOSER_BUSY_HINT);
	assert.equal(hint(false, false, true, true), "Message the agent… (Enter starts a turn, Shift+Enter adds a line, / for commands, paste or drop images)");
	assert.equal(hint(false, false, true), "Message the agent… (Enter starts a turn, Shift+Enter adds a line, / for commands)");
	assert.equal(hint(false, false, false), "Message the agent… (Enter types it into its Rex block, Shift+Enter adds a line)");
	assert.equal(hint(true, true, true), "Message · Enter steers");
	assert.equal(hint(true, false, true, true), "Message · Enter starts a turn");
	assert.equal(hint(true, false, false), "Message · Enter types in its block");
	// A phone keyboard has Enter but no modifier keys: no touch hint names one.
	const touchHints = [true, false].flatMap(busy => [true, false].flatMap(control => hint(true, busy, control)));
	for (const text of touchHints) assert.doesNotMatch(text, /Alt|Shift|Ctrl|Esc|⌘|⌥/, `a touch hint names a key a phone lacks: ${text}`);
});

