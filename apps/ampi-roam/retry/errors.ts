// Which failures pass by themselves. Two lists over the provider's words, because a failed run keeps nothing else:
// a text must be on the first and on nothing of the second. A text that is on neither does not pass: a retry that cannot
// help costs money and hides what the person has to do.
import { type AssistantMessage, isContextOverflow, isRetryableAssistantError, type LiveDoc } from "@earendil-works/pi-roam/v1/worker";

type Failure = Pick<NonNullable<ReturnType<typeof LiveDoc.definition.initial>["runFailure"]>, "reason" | "detail">;

/** The network, or the provider's own trouble in words that say so. A bare 5xx says it too; one with other words does not. */
const PASSING = new RegExp([
	"timed? ?-?out", "ETIMEDOUT", "_TIMEOUT",
	"ECONNRESET", "ECONNREFUSED", "ECONNABORTED", "EPIPE", "EHOSTUNREACH", "ENETUNREACH", "ENETDOWN", "ENOTFOUND", "EAI_AGAIN",
	"UND_ERR_SOCKET", "ERR_HTTP2", "GOAWAY", "socket hang up", "other side closed", "fetch failed", "connection error",
	"connection (?:was )?(?:dropped|lost|closed|reset|refused)", "stream (?:ended (?:before|without)|was interrupted|disconnected before)", "upstream connect error", "cut short",
	"overloaded", "service.?unavailable", "internal.server.error", "bad gateway",
	"^\\W*(?:\\w+ API error \\(5\\d\\d\\):\\W*)?(?:http\\W*)?(?:50[0234]|52\\d)\\W*(?:status code)?\\W*(?:no body)?\\W*$",
].join("|"), "i");

/** What waiting does not repair, also where a gateway wraps it in a 5xx or a timeout, or invites to retry. */
const LASTING = new RegExp([
	"sign(?:ed)?[ -]?in", "log(?:ged)?[ -]?in(?!\\.)", "api.?key", "authenticat", "unauthori", "credential", "permission", "forbidden", "disabled",
	"revoked", "expired", "suspended",
	"(?<![\\w.])4(?:0[0-7]|1\\d|2\\d)(?![\\w.])",
	"(?<![a-z])limit", "(?<![a-z])caps?(?![a-z])", "resets(?![a-z])", "quota", "credit", "billing", "\\bbalance\\b", "payment", "extra usage", "insufficient",
	"too (?:large|many)", "(?<!taking )too long", "exceed", "maximum",
	"refused (?:this request|by)", "declined", "blocked", "flagged", "safeguard", "safety", "content.?filter", "policy", "violat", "terms of",
	"certificate", "self.signed", "CERT_", "older than", "deprecated", "cannot find", "not.found", "does not exist", "no available", "invalid", "not supported", "unsupported",
].join("|"), "i");

/** A proxy's page is judged by its title, so that a page about something else does not pass, and by all that it shows. */
function read(detail: string): { says: string; shows: string } {
	if (!/<(?:!doctype )?html/i.test(detail)) return { says: detail, shows: detail };
	return {
		says: /<title[^>]*>([^<]*)/i.exec(detail)?.[1] ?? "",
		shows: detail.replace(/<(style|script)\b[\s\S]*?<\/\1>/gi, " ").replace(/<[^>]*>/g, " "),
	};
}

export function passes({ reason, detail }: Failure): boolean {
	// The last of the run's own attempts was cut off by a restart of the server. No tool runs while the model answers.
	if (reason === "interrupted") return true;
	if (reason !== "model_error" || !detail) return false;
	const message = { stopReason: "error", errorMessage: detail } as AssistantMessage;
	const { says, shows } = read(detail);
	return isRetryableAssistantError(message) && !isContextOverflow(message) && PASSING.test(says) && !LASTING.test(shows);
}
