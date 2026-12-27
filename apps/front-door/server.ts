// Reads the settings and follows the board while a page holds them, so that a page gets a few days instead of the
// board's whole state.
import {
	type Context,
	contribute,
	defineFacet,
	type FollowAttachment,
	type FollowObserver,
	reportError,
	sleep,
	until,
	type WorkspaceId,
	withCancel,
} from "@earendil-works/pi-roam/v1";
import { type WidgetId, WidgetKind } from "@earendil-works/pi-roam/v1/html-widgets";
import {
	admitOwner,
	type ConfigEntryReport,
	ConfigFiles,
	type ConfigState,
	configFile,
	ServerRuntime,
} from "@earendil-works/pi-roam/v1/server";
import { type Board, REPORTER, type Settings, SettingsFile } from "./config.ts";
import { FrontDoor } from "./contract.ts";
import { askDays, isZone } from "./waiting.ts";

/** The wait after the board could not be read, doubling to the second. */
const RETRY_MS = 1_000;
const RETRY_MAX_MS = 60_000;

type Days = string[] | null;

/** The Pi's settings; while its file can't be read, the last that could. */
function settingsOf({ layers: { pi } }: ConfigState<Settings, Settings>): Settings | null {
	return pi.kind === "read" ? pi.value : pi.kind === "unreadable" ? (pi.held?.value ?? null) : null;
}

export default defineFacet((host, facet) => {
	facet.contribute(ConfigFiles, [SettingsFile]);
	contribute(host, REPORTER, (self) => {
		const file = configFile(self, SettingsFile);
		self.on(self.follow(file.attach), ({ value: state }) => {
			const settings = settingsOf(state);
			const entries: ConfigEntryReport[] = Object.keys(settings ?? {}).map((key) => ({
				at: `/${key}`,
				layer: "pi",
				status: "applied",
				text: "shown on Home and in Coding",
			}));
			const zone = settings?.top?.board?.later?.zone;
			if (zone !== undefined && !isZone(zone))
				entries.push({
					at: "/top/board/later/zone",
					layer: "pi",
					status: "not-applied",
					text: "no such time zone (Asia/Tokyo is one): an ask put off can't be counted, so no number shows",
				});
			file.report({ generation: state.generation, reporter: REPORTER, entries });
		});
	});
	host.serve(
		FrontDoor,
		(_params, _principal, _admitted, self) => {
			const { value: runtime } = self.registry(ServerRuntime);
			const settings = self.derive([self.follow(configFile(self, SettingsFile).attach)], ([state]) =>
				settingsOf(state),
			);
			const board = self.writable<Board | null>(null);
			self.on(settings, ({ value }) => {
				const next = value?.top?.board ?? null;
				// Another setting changed: the board is followed on.
				if (JSON.stringify(next) !== JSON.stringify(board.value)) board.set(next);
			});

			/** Tells `told` the board's days until `ctx` ends or the board goes. */
			const read = (at: Board, told: (days: Days) => void, ctx: Context) =>
				runtime.host.root(async (root) => {
					const params = { workspace: at.workspace as WorkspaceId, thing: at.widget as WidgetId };
					const widget = await root.get(WidgetKind.contract, params);
					if (widget.widgetState === undefined) throw new Error("the board's state is not to be read");
					await until(widget.widgetState, (state) => state !== undefined, root);
					const watch = await widget.widgetState.watch(root);
					try {
						told(askDays(watch.value.value, at));
						watch.start(async (call) => told(call.kind === "value" ? askDays(call.value.value, at) : null));
						const end = await watch.closed;
						if (end.kind === "failed" || end.kind === "listener_error") throw end.error;
					} finally {
						await watch.stop();
					}
				}, ctx);

			async function follow(
				at: Board | null,
				observer: FollowObserver<Days>,
				context: Context,
			): Promise<FollowAttachment<Days>> {
				if (at === null) return { value: null, detach: () => {} };
				const { context: ctx, cancel } = withCancel(context);
				const tell = (value: Days) => {
					if (ctx.abortSignal?.aborted !== true)
						observer.advance({ kind: "value", value, ops: [["r", value]], retired: false }, ctx);
				};
				void (async () => {
					let wait = RETRY_MS;
					let said = false;
					const heard = (days: Days) => {
						wait = RETRY_MS;
						said = false;
						tell(days);
					};
					while (ctx.abortSignal?.aborted !== true) {
						await read(at, heard, ctx).catch((error: unknown) => {
							if (ctx.abortSignal?.aborted === true || said) return;
							said = true;
							reportError(
								"hc.home: the board can't be read",
								error instanceof Error ? error.message : String(error),
								ctx,
							);
						});
						// An unknown number is shown as none, never as the last one.
						tell(null);
						await sleep(wait, ctx).catch(() => {});
						wait = Math.min(2 * wait, RETRY_MAX_MS);
					}
				})();
				return { value: null, detach: cancel };
			}
			const asks = self.follow(board, follow);
			return {
				front: self.derive([settings, asks], ([now, days]) => ({
					top: now?.top ? { session: now.top.session, title: now.top.title ?? null, board: now.top.board !== undefined, asks: days } : null,
					apps:
						now?.apps?.map((app) =>
							typeof app === "string" ? { app, glyph: null } : { app: app.app, glyph: app.glyph },
						) ?? null,
				})),
			};
		},
		{ admit: admitOwner },
	);
});
