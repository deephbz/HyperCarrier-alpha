// The Home app: the top session as one large card, the apps as tiles below it, and one way to Settings.
import { PI_WORKSPACE } from "@earendil-works/pi-roam/v1";
import { CodingApp } from "@earendil-works/pi-roam/v1/coding";
import {
	Apps,
	homePath,
	type RegisteredApp,
	SettingsIcon,
	useCommandKeys,
	useLinkHref,
	useLinks,
	useMessages,
	useMessageText,
	useRegistry,
	useWorkspace,
} from "@earendil-works/pi-roam/v1/web";
import { AppTiles } from "@earendil-works/pi-roam/v1/web/chrome";
import type { PixelGlyph } from "@earendil-works/pi-roam/v1/web/home";
import { WorkingMark } from "@earendil-works/pi-roam/v1/web/transcript";
import type { CSSProperties } from "react";
import { OpenTop, type Top, useFront, useTop } from "./front.ts";
import { GLYPHS, glyph, TOP_GLYPH } from "./glyphs.ts";
import styles from "./home.module.css";
import { messages } from "./messages.ts";

export function FrontDoorHome() {
	const front = useFront();
	const top = useTop(front);
	const apps = useRegistry(Apps);
	const { t } = useMessages(messages);
	if (front === undefined || apps === undefined) return null;
	return (
		<div className={styles.page} data-front-door="">
			<div className={styles.column}>
				{top === undefined ? null : <TopCard top={top} />}
				{front?.apps ? (
					<nav aria-label={t("apps")} className={styles.apps}>
						{front.apps.flatMap(({ app: id, glyph: rows }) => {
							const app = [...apps.byId.values()].find(({ value }) => value.id === id)?.value;
							const own = rows === null ? GLYPHS[id] : glyph(...rows);
							return app === undefined ? [] : [<AppTile app={app} glyph={own} key={id} />];
						})}
					</nav>
				) : (
					// No list of apps, or not an owner: every app of the page, as Pi lists them.
					<AppTiles />
				)}
				<SettingsLink />
			</div>
		</div>
	);
}

function TopCard({ top }: { readonly top: Top }) {
	const { t } = useMessages(messages);
	const keys = useCommandKeys(OpenTop);
	const { title, href, state, waiting } = top;
	const inside = (
		<>
			<Glyph glyph={TOP_GLYPH} />
			<span className={styles.words}>
				<span className={styles.topTitle}>{title}</span>
				<span className={styles.line} data-front-door-line="">
					{state === "gone" ? (
						t("missing")
					) : waiting === undefined ? null : (
						<span className={waiting > 0 ? styles.waiting : undefined}>{t("waiting", waiting)}</span>
					)}
				</span>
			</span>
			{state === "gone" || state === "unknown" ? null : (
				<span className={styles.state} data-front-door-state={state}>
					{state === "working" ? <WorkingMark working /> : null}
					{t(state)}
				</span>
			)}
			{keys === null || state === "gone" ? null : (
				<span aria-hidden="true" className={styles.key}>
					{keys}
				</span>
			)}
		</>
	);
	return state === "gone" ? (
		<div className={styles.top} data-front-door-top="gone">
			{inside}
		</div>
	) : (
		<a className={styles.top} data-front-door-top="" href={href}>
			{inside}
		</a>
	);
}

function AppTile({ app, glyph }: { readonly app: RegisteredApp; readonly glyph: PixelGlyph | undefined }) {
	const text = useMessageText();
	const href = useLinkHref()(homePath([], app.id));
	const Icon = app.icon;
	return (
		<a className={styles.tile} data-front-door-app={app.id} href={href}>
			{glyph === undefined ? (
				<span aria-hidden="true" className={styles.icon}>
					<Icon />
				</span>
			) : (
				<Glyph glyph={glyph} />
			)}
			<span className={styles.title}>{text(app.title)}</span>
		</a>
	);
}

function Glyph({ glyph }: { readonly glyph: PixelGlyph }) {
	return (
		<span
			aria-hidden="true"
			className={styles.glyph}
			style={{ gridTemplateColumns: `repeat(${glyph.columns}, var(--cell))` }}
		>
			{glyph.cells.map(([row, column, color]) => (
				<i
					data-color={color}
					key={`${row}:${column}`}
					style={{ gridArea: `${row + 1} / ${column + 1}` } as CSSProperties}
				/>
			))}
		</span>
	);
}

const INFO = ["info"] as const;

/** Pi's Settings, in Coding: models, plugins and the rest live there, and Coding's rail leads back. */
function SettingsLink() {
	const { t } = useMessages(messages);
	const links = useLinks();
	const pi = useWorkspace(PI_WORKSPACE, INFO);
	if (pi.kind !== "ready" || !pi.held.data.info.present) return null;
	const href = links.href(
		{ kind: "workspace", workspace: pi.held.data.info.workspace },
		{ kind: "app", app: CodingApp, piece: ["~settings"] },
	);
	return (
		<a className={styles.settings} data-front-door-settings="" href={href}>
			<SettingsIcon aria-hidden="true" />
			{t("settings")}
		</a>
	);
}
