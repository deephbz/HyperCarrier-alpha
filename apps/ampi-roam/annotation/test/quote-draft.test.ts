// Original Composer examples from apps/ampi/test/quote-draft.test.ts, plus the Elanor segment boundary.
import assert from "node:assert/strict";
import { test } from "node:test";
import { appendDraftQuote, quoteSuffix } from "../draft.ts";

test("quote every selected line, not the optional note; repeated quotes end with one blank line", () => {
	const first = appendDraftQuote({ text: "" }, "One\r\n\r\nTwo", "My note");
	assert.equal(first.text, "> One\n> \n> Two\n\nMy note\n\n");
	assert.equal(appendDraftQuote(first, "Three", "").text, first.text + "> Three\n\n");
	assert.equal(appendDraftQuote({ text: "Existing" }, "One", "").text, "Existing\n\n> One\n\n");
	assert.equal(appendDraftQuote({ text: "Line\n" }, "One", "").text, "Line\n\n> One\n\n");
	assert.equal(appendDraftQuote(first, "  ", "ignored"), first);
});

test("preserve the draft, code indentation and selected spaces; normalize lone CR and trim only the note", () => {
	const original = { text: "Kept  \n\n\n", attachments: ["image"] };
	const next = appendDraftQuote(original, "  code\r> nested  ", "  是  ");
	assert.equal(next.text, "Kept  \n\n\n>   code\n> > nested  \n\n是\n\n");
	assert.equal(next.attachments, original.attachments);
	assert.equal(original.text, "Kept  \n\n\n");
	assert.equal(appendDraftQuote(next, "again", " \t ").text, next.text + "> again\n\n");
});

test("the insert suffix separates text after a chip, including when the preceding text ended with newlines", () => {
	const chip = { id: "example", label: "example" };
	assert.equal(quoteSuffix([], "One", ""), "> One\n\n");
	assert.equal(quoteSuffix(["Text\n\n", chip], "One", ""), "\n\n> One\n\n");
	assert.equal(quoteSuffix([chip, "Line\n"], "One", ""), "\n> One\n\n");
	assert.equal(quoteSuffix([chip, "Line\n\n"], "One", ""), "> One\n\n");
	assert.equal(quoteSuffix([chip], "  ", "ignored"), "");
});
