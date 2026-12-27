// AmPi owns only the request rows on its Needs-you card and the return point. Pi owns every request read and response.
import {
	checkValue, PI_WORKSPACE, type RequestId, RequestInbox, type RequestInboxPage, type RequestView, type Static,
} from "@earendil-works/pi-roam/v1";
import { CodingApp } from "@earendil-works/pi-roam/v1/coding";
import { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import {
	RequestSheet, SheetFrame, useAction, useHeld, useLinks, useMe, useRequest, useSheet, useWorkspace,
} from "@earendil-works/pi-roam/v1/web";
import { TimeAgo } from "@earendil-works/pi-roam/v1/web/sessions";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import css from "./decision.module.css";

const info = ["info"] as const;
const revision = ["revision"] as const;
const coding = { kind: "app", app: CodingApp } as const;
type Page = Static<typeof RequestInboxPage>;

export const REQUESTS = 50;
// RequestInbox.revision includes native access changes (request-objects.ts). Only reuse the read on Back,
// while its reference still lingers and no row has expired. Response permissions always come from useRequest.
const lastInbox = new WeakMap<object, { revision: string; page: Page }>();

/** Hold one Inbox read above the page switch. The preview and the cards always use the same revision. */
export function useRequests(connected: boolean) {
	const hold = useHeld(RequestInbox, {}, revision);
	const held = hold.kind === "ready" ? hold.held : undefined;
	const { overlap } = useAction(held);
	const version = held?.data.revision;
	const server = useMemo(() => ({ held, connected, version }), [held, connected, version]);
	const committed = useRef(server);
	useLayoutEffect(() => { committed.current = server; }, [server]);
	const [attempt, refresh] = useState(0);
	// On expiry or a native answer, refresh only if the revision didn't already advance.
	const onRefresh = useCallback(() => {
		if (committed.current !== server) return;
		if (server.held) lastInbox.delete(server.held.plain);
		refresh(n => n + 1);
	}, [server]);
	const generation = useMemo(() => ({ server, attempt }), [server, attempt]);
	const [result, setResult] = useState<{ generation: object; page?: Page } | undefined>(() => {
		const cached = connected && held && lastInbox.get(held.plain);
		if (cached && cached.revision === version && cached.page.rows.every(row => row.expiresAt > Date.now()))
			return { generation, page: cached.page };
		return undefined;
	});
	const pending = useRef<{ generation: object; read: Promise<Page | undefined> } | undefined>(undefined);
	useEffect(() => {
		if (!held) return;
		if (!connected) {
			lastInbox.delete(held.plain);
			return;
		}
		if (pending.current?.generation !== generation) {
			const read = overlap(ctx => held.plain.actionablePage({ limit: REQUESTS }, ctx))
				.then(reply => reply.kind === "done" ? reply.value : undefined);
			pending.current = { generation, read };
		}
		let current = true;
		void pending.current.read.then(page => {
			if (!current) return;
			if (page) lastInbox.set(held.plain, { revision: held.data.revision, page });
			else lastInbox.delete(held.plain);
			setResult(page ? { generation, page } : { generation });
		});
		return () => { current = false; };
	}, [generation, held, connected, overlap]);
	const answer = result?.generation === generation ? result : undefined;
	const page = answer?.page;
	const failed = hold.kind === "failed" || hold.kind === "unavailable" || (answer && !page);
	return { page, failed, onRefresh, held, connected };
}

type Inbox = ReturnType<typeof useRequests>;

/** Request rows shown before the Needs-you card's "See all in Inbox". */
export const SHOWN = 12;

function useInboxHref() {
	const pi = useWorkspace(PI_WORKSPACE, info);
	const links = useLinks();
	if (pi.kind !== "ready") return undefined;
	const root = pi.held.data.info.workspace;
	return (id?: RequestId) => links.href({ kind: "workspace", workspace: root }, {
		...coding, piece: id === undefined ? ["~inbox"] : ["~inbox", id],
	});
}

/** The Needs-you card's heading link: the native Inbox, which keeps every request and its history. */
export function InboxLink({ page }: Pick<Inbox, "page">) {
	const href = useInboxHref();
	if (!href) return null;
	return <a data-ampi-inbox="" className={css.inbox} href={href()}>
		{page && (page.rows.length > SHOWN || page.next !== undefined) ? "See all in Inbox" : "Open Inbox"} →
	</a>;
}

/**
 * The Inbox's actionable requests as the first rows of the Needs-you card, the only decisions on the page; each opens
 * the native request sheet in place. Not narrowed by the project or title filter: a decision never hides.
 */
export function Requests(inbox: Inbox) {
	const me = useMe();
	if (me?.kind !== "person") return null;
	return <Rows key={me.person} {...inbox} />;
}

function Rows({ page, failed, onRefresh, held, connected }: Inbox) {
	const href = useInboxHref();
	const list = useRef<HTMLDivElement>(null);
	const sheet = useSheet();
	const [selected, select] = useState<RequestId>();
	const detail = sheet.isOpen("decision") ? selected : undefined;
	// Keep this same hook mounted through selection. An answered request leaves the rows, not its sheet.
	const state = useRequest(detail ?? page?.rows[0]?.request, { onRefresh });
	function review(id: RequestId) {
		const rail = list.current?.closest<HTMLElement>("[data-ampi-scroll]");
		const top = rail?.scrollTop;
		select(id);
		sheet.open("decision", {
			ended: () => requestAnimationFrame(() => {
				if (sheet.isOpen("decision") || !list.current) return;
				const buttons = list.current.querySelectorAll<HTMLButtonElement>("[data-ampi-review-request]");
				const row = Array.from(buttons).find(button => button.dataset.ampiReviewRequest === id);
				(row ?? list.current.closest("section")?.querySelector<HTMLElement>("[data-ampi-inbox]"))?.focus({ preventScroll: true });
				if (rail && top !== undefined) rail.scrollTop = top;
			}),
		});
	}
	if (!href) return null;
	return (
		<div ref={list} className={css.requests} data-ampi-requests="">
			{!connected ? <p>Reconnect to check requests.</p> : failed ? (
				<p role="alert">Can’t load requests. {held && <button type="button" onClick={onRefresh}>Retry</button>}</p>
			) : !page ? <p role="status">Checking Inbox…</p> : page.rows.slice(0, SHOWN).map(row => {
				const title = typeof row.title === "string" ? row.title : row.description || row.type;
				return (
					<div key={row.request} className={css.ask}>
						<button type="button" aria-haspopup="dialog" data-ampi-review-request={row.request}
							data-ampi-warm={detail === undefined && state.view?.available && state.view.request === row.request ? true : undefined}
							title={`${title}\n${row.place} · ${row.asker}${row.why ? ` · ${row.why}` : ""}`}
							onClick={() => review(row.request)}>
							<span className={css.glyph} aria-hidden="true">?</span>
							<span className={css.title}><bdi>{title}</bdi><span> · {row.place} · {row.asker}{row.why ? ` · ${row.why}` : ""}</span></span>
							<TimeAgo at={row.raisedAt} />
						</button>
						<a data-ampi-request={row.request} href={href(row.request)} aria-label={`Open ${title} in Inbox`}>Inbox ↗</a>
					</div>
				);
			})}
			{detail !== undefined && <SheetFrame title="Inbox request" onClose={sheet.close}>
				<Decision key={detail} id={detail} state={state} connected={connected} href={href(detail)} back={sheet.close} />
			</SheetFrame>}
		</div>
	);
}

function Decision({ id, state, connected, href, back }: {
	id: RequestId; state: ReturnType<typeof useRequest>; connected: boolean; href: string; back: () => void;
}) {
	const button = useRef<HTMLButtonElement>(null);
	useEffect(() => button.current?.focus({ preventScroll: true }), []);
	const { view } = state;
	return <section className={css.detail} data-ampi-decision={id} aria-label="Review request">
		<nav>
			<button type="button" ref={button} data-ampi-decision-back="" onClick={back}>← Back to AmPi</button>
			<a href={href}>Open in Inbox ↗</a>
		</nav>
		{!connected ? <p role="status">Reconnect to review this request.</p>
			: state.unavailable ? <p role="status">Request unavailable.</p>
			: state.failed ? <p role="alert">Can’t load this request. Open it in Inbox.</p>
			: <RequestSheet state={state}
				requester={view && <div className={css.requester}><strong>{view.asker}</strong> · {view.place}</div>}
				navigation={view?.available && view.conversation && <Origin origin={view.conversation} />} />}
	</section>;
}

// Only a complete origin from the current native read may link to a committed entry.
function Origin({ origin }: { origin: NonNullable<RequestView["conversation"]> }) {
	const links = useLinks();
	const { session, key, entry } = origin;
	const positive = (value: string) => Number.isSafeInteger(Number(value)) && Number(value) > 0 && String(Number(value)) === value;
	if (!entry || checkValue(ConversationKey, key) !== undefined || !positive(key) || !positive(entry)) return null;
	return <a className={css.origin} href={links.href({ kind: "workspace", workspace: session }, {
		...coding, piece: ["~c", key, "~entry", entry],
	})}>Open original request · Conversation {key} · #{entry} ↗</a>;
}
