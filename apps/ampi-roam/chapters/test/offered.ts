// Narrow a preview answer to the offer a test expects; a refusal fails with its reason category.
import assert from "node:assert/strict";
import type { Preview, PreviewUnavailable } from "../contract.ts";

export function offered(answer: Preview | PreviewUnavailable | null): Preview {
	assert.ok(answer && !("unavailable" in answer), `expected an offer, got ${JSON.stringify(answer)}`);
	return answer;
}
