// Use Roam's own machine permissions, file picker and viewers. Never interpret file HTML in this app.
import { type SessionId, withAbortSignal } from "@earendil-works/pi-roam/v1";
import type { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { Files } from "@earendil-works/pi-roam/v1/files";
import { useAction, useComponent, useHeld, useRegistry } from "@earendil-works/pi-roam/v1/web";
import { FilePicker, FileViewers, type ViewedFile, type ViewerStatus } from "@earendil-works/pi-roam/v1/web/files";
import { useConversationLocation } from "@earendil-works/pi-roam/v1/web/sessions";
import { useEffect, useMemo, useState } from "react";
import css from "./artifacts.module.css";
import { Comment, type DraftSink } from "./Comment.tsx";
import { type FilesAccess, loadReport } from "./report.ts";

type Selection = { session: SessionId; conversation: string };
type Place = Selection & { machine: MachineId; start?: string; draft?: DraftSink | undefined };
type Result = Awaited<ReturnType<typeof loadReport>> | { error: string; snapshot?: undefined };
const empty = [] as const;

export function Report({ count, ...selection }: Selection & { count: number }) {
	const [open, toggle] = useState(false);
	return (
		<>
			<div className={css.row}>
				<h3>Artifacts{count ? ` · ${count}` : ""}</h3>
				<button type="button" aria-expanded={open} onClick={() => toggle(!open)}>
					{open ? "Close report" : "Open report"}
				</button>
			</div>
			{open && <Locate {...selection} />}
		</>
	);
}
/** The session folder's file review (picker → snapshot → `Comment`); with `draft`, its feedback goes to the draft. */
export function ReportFile({ draft, ...selection }: Selection & { draft?: DraftSink | undefined }) {
	return <Locate {...selection} draft={draft} />;
}
function Locate({ draft, ...selection }: Selection & { draft?: DraftSink | undefined }) {
	const location = useConversationLocation(selection.session, undefined);
	if (location.kind === "loading") return <output>Locating session folder…</output>;
	if (location.kind !== "ready" || location.key !== selection.conversation || !location.chosen)
		return <p>No current session machine available.</p>;
	const { machine, folder } = location.chosen;
	return <Choose key={JSON.stringify([machine, folder])} {...selection} machine={machine} start={folder} draft={draft} />;
}
function Choose(place: Place) {
	const Picker = useComponent(FilePicker);
	const [path, pick] = useState<string>();
	const hold = useHeld(Files, { workspace: place.session, machine: place.machine }, empty);
	if (hold.kind === "loading") return <output>Opening files…</output>;
	if (hold.kind !== "ready" || !Picker) return <p>Files unavailable on this machine.</p>;
	return (
		<div className={css.item}>
			{path ? (
				<>
					<div className={css.row}>
						<strong>{path}</strong>
						<button type="button" onClick={() => pick(undefined)}>
							Choose another
						</button>
					</div>
					<Read key={path} place={place} files={hold.held.plain} path={path} />
				</>
			) : (
				<>
					<small>Choose HTML or Markdown · UTF-8 up to 8 MiB</small>
					<div className={css.picker}>
						<Picker
							frame="inline"
							workspace={place.session}
							machine={place.machine}
							start={place.start}
							onPick={pick}
							onClose={() => pick(undefined)}
						/>
					</div>
				</>
			)}
		</div>
	);
}
function Read({ files, path, place }: { files: FilesAccess; path: string; place: Place }) {
	const { overlap } = useAction(files);
	const [result, set] = useState<Result>();
	const [preview, showPreview] = useState(false);
	useEffect(() => {
		if (result) return;
		const controller = new AbortController();
		void overlap((ctx) =>
			loadReport(files, path, withAbortSignal(controller.signal, ctx), window.location.origin),
		).then((answer) => {
			if (!controller.signal.aborted)
				set(
					answer.kind === "done"
						? answer.value
						: { error: "Could not read this report. Check access, size and UTF-8 encoding." },
				);
		});
		return () => controller.abort();
	}, [result, files, path, overlap]);
	if (!result) return <output>Capturing report…</output>;
	if (!result.snapshot)
		return (
			<p role="alert">
				{result.error}{" "}
				<button type="button" onClick={() => set(undefined)}>
					Retry
				</button>
			</p>
		);
	const { machine, session, conversation } = place;
	const source = { session, conversation, machine, path: result.entry.path };
	return (
		<>
			<small>
				Machine {machine} · {result.entry.size.toLocaleString()} bytes
				{path !== source.path ? ` · ${source.path}` : ""}
			</small>
			<Comment
				dest={source}
				snapshot={result.snapshot}
				format={result.viewer === "pi.files.page" ? "html" : "markdown"}
				draft={place.draft}
			/>
			{result.viewer === "pi.files.page" && (
				<>
					<button type="button" aria-expanded={preview} onClick={() => showPreview(!preview)}>
						{preview ? "Close current preview" : "Preview current file"}
					</button>
					{preview && <Preview files={files} report={result} />}
				</>
			)}
			<button
				type="button"
				onClick={() => {
					showPreview(false);
					set(undefined);
				}}
			>
				Discard review and reload file
			</button>
		</>
	);
}
export function Preview({
	files,
	report,
}: {
	files: Pick<FilesAccess, "page" | "download">;
	report: Extract<Result, { snapshot: object }>;
}) {
	// The built-in facet is named by folder in page stand-ins and by manifest in the installed app.
	const plugin = useRegistry(FileViewers)?.get(report.viewer);
	const Viewer = plugin?.plugin === "pi.files" || plugin?.plugin === "files" ? plugin.value.component : undefined;
	const [status, update] = useState<ViewerStatus>({ kind: "loading" });
	const file = useMemo<ViewedFile>(() => {
		const { name, path, size } = report.entry;
		return {
			name,
			path,
			size,
			text: async () => report.snapshot.source,
			page: async (ctx) => (await files.page({ path }, ctx)).url,
			url: async (lasts, ctx) => (await files.download({ path, lasts }, ctx)).url,
		};
	}, [files, report]);
	return (
		<div className={css.review}>
			<small>
				{report.viewer === "pi.files.page"
					? "Static preview of the current file, not the snapshot. Scripts and linked assets are off. Charts may be missing."
					: "Rendered Markdown · captured snapshot"}
			</small>
			{!Viewer || status.kind === "failed" ? (
				<p>Preview unavailable. Use the snapshot above.</p>
			) : (
				<div className={css.preview}>
					{status.kind === "loading" && <output>Loading preview…</output>}
					<Viewer file={file} onStatus={update} />
				</div>
			)}
		</div>
	);
}
