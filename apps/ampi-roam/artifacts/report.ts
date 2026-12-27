// Only the picked file is read. Never cache, display or include the signed transfer URL in a message.
import type { Context } from "@earendil-works/pi-roam/v1";
import { FILES_TEXT_MAX, type Files } from "@earendil-works/pi-roam/v1/files";
import type { PlainAccess } from "@earendil-works/pi-roam/v1/web";
import { capture } from "./feedback.ts";

export const maxBytes = 8 * 1024 * 1024;
export type FilesAccess = PlainAccess<typeof Files>;

// Enforce the limit even if the file grows between info and the signed transfer.
export async function bounded(response: Response, expected: number) {
	if (
		response.status !== 200 ||
		!response.body ||
		expected > maxBytes ||
		expected < 0 ||
		Number(response.headers.get("content-length")) > maxBytes
	) {
		await response.body?.cancel();
		throw new Error("Report unavailable or too large");
	}
	const reader = response.body.getReader();
	const bytes = new Uint8Array(expected);
	let offset = 0;
	try {
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			if (offset + value.byteLength > expected) throw new Error("Report grew during transfer");
			bytes.set(value, offset);
			offset += value.byteLength;
		}
	} finally {
		await reader.cancel();
	}
	if (offset !== expected || bytes.includes(0)) throw new Error("Incomplete or binary report");
	return capture(bytes);
}

export async function loadReport(
	files: Pick<FilesAccess, "info" | "read" | "download">,
	picked: string,
	ctx: Context,
	origin: string,
) {
	const entry = await files.info({ path: picked }, ctx);
	const { name, path, size } = entry;
	if (entry.kind !== "file" || !/\.(?:html?|md|markdown|mdown|mkd)$/i.test(name))
		return { error: "Choose an HTML or Markdown file." } as const;
	if (size > maxBytes) return { error: "This report exceeds the 8 MiB review limit." } as const;
	const viewer = /\.html?$/i.test(name) ? "pi.files.page" : "pi.files.markdown";
	if (size <= FILES_TEXT_MAX) {
		const read = await files.read({ path }, ctx);
		if (read.kind !== "text") return { error: "Choose a UTF-8 report, or retry if it changed." } as const;
		// A UTF-8 BOM is removed by Files.read; fetch original bytes if re-encoding cannot reproduce their length.
		if (read.size === size && new TextEncoder().encode(read.text).length === size)
			return { entry, viewer, snapshot: await capture(read.text) } as const;
	}
	const address = new URL((await files.download({ path, lasts: "once" }, ctx)).url, origin);
	if (address.origin !== origin || !["http:", "https:"].includes(address.protocol))
		throw new Error("Unexpected download origin");
	const response = await fetch(address, {
		mode: "same-origin",
		cache: "no-store",
		redirect: "error",
		referrerPolicy: "no-referrer",
		signal: ctx.abortSignal,
	});
	return { entry, viewer, snapshot: await bounded(response, size) } as const;
}
