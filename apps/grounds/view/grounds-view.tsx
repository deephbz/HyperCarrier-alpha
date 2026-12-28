// Grounds on the page: the app, which finds the one Grounds of this Pi or starts it, and the thing's own view. Both hold
// the thing and hand its state to `pageIn`, which draws.
import { Button, TextArea } from "@earendil-works/elanor-react";
import { PI_WORKSPACE, type SessionId, sessionOf, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { CodingApp } from "@earendil-works/pi-roam/v1/coding";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { ErrorLine, type Held, type ThingViewProps, useAction, useHeld, useLinks, useMe, useMessages, useRolePlaces, useThing, useWorkspace } from "@earendil-works/pi-roam/v1/web";
import { firstOffered, useSessionModels } from "@earendil-works/pi-roam/v1/web/providers";
import { useNearestDefaults } from "@earendil-works/pi-roam/v1/web/sessions";
import { type RefObject, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { AllGrounds } from "../all.ts";
import { type GroundsId, GroundsKind, type Meta, type Sending } from "../contract.ts";
import { messages } from "../messages.ts";
import type { Bridge } from "./actions.ts";
import type { T } from "./ground.ts";
import type { Hand } from "./hand.ts";
import css from "./grounds.module.css";
import { type Page, pageIn } from "./page.ts";

export const GROUNDS_READ = ["facts", "hand"] as const;
type Ready = Held<typeof GroundsKind.contract, typeof GROUNDS_READ>;

/** The thing's own view, beside whatever holds it. */
export function GroundsScreen({ thing, held }: ThingViewProps<typeof GroundsKind, typeof GROUNDS_READ>) {
	return <Kept held={held} key={thing} />;
}

/** What the start leaves for the page to do once it stands: words to send, or the example to show. */
type First = { readonly text: string } | { readonly sample: true };
const NOTHING: RefObject<First | null> = { current: null };

const EVERY = {} as const;
/** The sessions this person may name as a Keeper; `undefined` until they are known. */
function useSessions(): readonly { readonly session: string; readonly name: string }[] | undefined {
	const places = useRolePlaces(PI_WORKSPACE, EVERY);
	return places.kind === "ready" ? places.rows.filter((row) => row.kind === SessionWorkspace.name).map((row) => ({ session: row.workspace, name: row.name })) : undefined;
}
function SessionChoice({ value, choose, none }: { value: string; choose: (session: string) => void; none: string }) {
	const { t } = useMessages(messages);
	const sessions = useSessions() ?? [];
	return (
		<select aria-label={t("whoKeeps")} className={css.choice} data-grounds-keeper="" onChange={(event) => choose(event.currentTarget.value)} value={value}>
			<option value="">{none}</option>
			{sessions.map(({ session, name }) => <option key={session} value={session}>{name}</option>)}
		</select>
	);
}
/** The page, and above it, when nobody keeps it or the person asks, who does. */
function Kept({ held, first = NOTHING }: { held: Ready; first?: RefObject<First | null> }) {
	const { t } = useMessages(messages);
	const [asked, ask] = useState(false);
	const [picked, pick] = useState<string>();
	const appoint = useAction(held);
	const sessions = useSessions();
	const { sample, chief } = (held.data.facts.meta ?? {}) as Partial<Meta>;
	const write = held.can.write;
	const gone = !sample && sessions !== undefined && !sessions.some(({ session }) => session === chief);
	const toggle = useCallback(() => ask((now) => !now), []);
	const save = async () => {
		if (write === undefined || !picked) return;
		const answer = await appoint.run((ctx) => write.appoint({ lane: null, session: picked as SessionId }, ctx));
		if (answer.kind !== "done") return;
		pick(undefined);
		ask(false);
	};
	return (
		<div className={css.kept}>
			{write !== undefined && (gone || asked) && (
				<div className={css.keeper} data-grounds-keep="" role="group">
					<span>{t(gone ? "nobodyKeeps" : "whoKeeps")}</span>
					<SessionChoice choose={pick} none={t("chooseSession")} value={picked ?? (gone ? "" : (chief ?? ""))} />
					<Button data-grounds-appoint="" disabled={!picked || picked === chief} hierarchy="primary" onClick={() => void save()} pending={appoint.pending}>{t("letItKeep")}</Button>
					{!gone && <Button hierarchy="secondary" onClick={toggle}>{t("cancel")}</Button>}
					<ErrorLine text={appoint.error} />
				</div>
			)}
			<Shown first={first} held={held} whoKeeps={toggle} />
		</div>
	);
}

function Shown({ held, first, whoKeeps }: { held: Ready; first: RefObject<First | null>; whoKeeps: () => void }) {
	const { t } = useMessages(messages);
	const action = useAction(held);
	const links = useLinks();
	const frame = useRef<HTMLDivElement>(null);
	const page = useRef<Page | null>(null);
	const { facts, hand } = held.data;
	const write = held.can.write;

	/** Calls overlap: what is typed goes while an answer is on its way. A refusal is thrown, the page says it. */
	const call = async (does: (write: NonNullable<Ready["can"]["write"]>, ctx: Parameters<Parameters<typeof action.overlap>[0]>[0]) => Promise<unknown>): Promise<void> => {
		if (write === undefined) throw new Error("read only");
		const answer = await action.overlap((ctx) => does(write, ctx));
		if (answer.kind !== "done") throw new Error("refused");
	};
	const latest = useRef<{ call: typeof call; links: typeof links; t: T }>({ call, links, t: t as unknown as T });
	useLayoutEffect(() => {
		latest.current = { call, links, t: t as unknown as T };
	});

	useLayoutEffect(() => {
		const bridge: Bridge = {
			put: (changes) => latest.current.call((write, ctx) => write.put({ changes }, ctx)),
			send: (what: Sending) => latest.current.call((write, ctx) => write.send({ requestId: crypto.randomUUID(), what }, ctx)),
			undo: (rev) => latest.current.call((write, ctx) => write.undo({ rev }, ctx)),
			clearSample: () => latest.current.call((write, ctx) => write.start({ kind: "clear" }, ctx)),
			whoKeeps,
			openGarden: ({ session, garden }) => latest.current.links.open({ kind: "workspace", workspace: session as SessionId }, { kind: "app", app: CodingApp, piece: ["~thing", garden] }),
		};
		const made = pageIn(frame.current!, ((...args: Parameters<T>) => latest.current.t(...args)) as T, bridge);
		page.current = made;
		return () => {
			page.current = null;
			made.close();
		};
	}, [whoKeeps]);
	useLayoutEffect(() => {
		page.current?.show(facts as Record<string, unknown>, hand as Record<string, unknown>, write !== undefined);
		if (first.current !== null && write !== undefined) {
			const begin = first.current;
			first.current = null;
			if ("text" in begin) page.current?.tell(begin.text);
			else void latest.current.call((write, ctx) => write.start({ kind: "sample" }, ctx)).catch(() => {});
		}
	}, [facts, hand, write, first]);
	return <div className={css.grounds} data-grounds="" ref={frame} />;
}

const ALL = ["all"] as const;
const INFO = ["info"] as const;
/** The app: the whole window for the Grounds of Pi itself, or its start. One made in a session is that session's, and may have readers there. */
export function GroundsApp() {
	const { t } = useMessages(messages);
	const me = useMe();
	const owner = me?.kind === "person" && me.owner;
	const all = useHeld(AllGrounds, owner ? {} : undefined, ALL);
	const pi = useWorkspace(PI_WORKSPACE, INFO);
	const home = pi.kind === "ready" ? pi.held.data.info.workspace : undefined;
	const card = all.kind === "ready" && home !== undefined ? all.held.data.all.find((one) => one.workspace === home) : undefined;
	const first = useRef<First | null>(null);
	if (me !== undefined && !owner) return <p className={css.notice}>{t("ownersOnly")}</p>;
	if (all.kind === "failed" || all.kind === "unavailable") return <p className={css.notice} role="alert">{t("cannotRead")}</p>;
	if (all.kind !== "ready" || home === undefined) return null;
	return card === undefined ? <Start first={first} pi={home} /> : <Whole first={first} grounds={card.grounds as GroundsId} workspace={card.workspace as WorkspaceId} />;
}
function Whole({ workspace, grounds, first }: { workspace: WorkspaceId; grounds: GroundsId; first: RefObject<First | null> }) {
	const hold = useThing(GroundsKind, workspace, grounds, GROUNDS_READ);
	const { t } = useMessages(messages);
	if (hold.kind === "failed" || hold.kind === "unavailable") return <p className={css.notice} role="alert">{t("cannotRead")}</p>;
	if (hold.kind !== "ready") return null;
	const { held } = hold;
	const { sample, chief } = (held.data.facts.meta ?? {}) as Partial<Meta>;
	// Made, but nobody keeps it and nothing stands in it: the example was taken away.
	const bare = !sample && !chief && !Object.keys(held.data.facts).some((key) => key.startsWith("area:"));
	return bare && first.current === null && held.can.write !== undefined ? <Start first={first} held={held} pi={workspace} /> : <Kept first={first} held={held} key={grounds} />;
}

const NONE = [] as const;
/** What they said while nobody could hear it: begun, or kept and not sent. */
function unheard(hand: Readonly<Record<string, unknown>>): string {
	const begun = (hand["draft:whole"] as Hand["draft"]["whole"])?.text;
	const kept = Object.entries(hand).filter(([key]) => key.startsWith("sent:")).map(([, one]) => one as Hand["sent"][string]).filter((one) => one.sent === undefined).map((one) => one.text);
	return [...new Set([...kept, ...(begun === undefined ? [] : [begun])])].join("\n\n");
}
/** Nothing stands here yet: one box to say what is on one's mind. Sending it makes a chief of staff and the Grounds. */
function Start({ first, held: there, pi: home }: { first: RefObject<First | null>; held?: Ready; pi: WorkspaceId }) {
	const { t } = useMessages(messages);
	const pi = useWorkspace(PI_WORKSPACE, NONE);
	const held = pi.kind === "ready" ? pi.held : undefined;
	const make = held?.can.make;
	const action = useAction(held);
	const appoint = useAction(there);
	const [text, setText] = useState(() => (there === undefined ? "" : unheard(there.data.hand as Record<string, unknown>)));
	const [keeper, setKeeper] = useState("");
	const [sample, setSample] = useState(false);
	// The model a new session starts with, as Coding's own start chooses it. Without one nobody would answer.
	const nearest = useNearestDefaults(home);
	const offered = useSessionModels(home, "new");
	const model = (nearest.kind === "ready" ? nearest.defaults?.model : undefined) ?? firstOffered(offered.kind === "ready" ? offered.rows : undefined);
	const known = nearest.kind !== "loading" && offered.kind !== "loading";
	const noModel = known && model === null && keeper === "";
	const box = useRef<HTMLTextAreaElement>(null);
	useEffect(() => box.current?.focus({ preventScroll: true }), []);
	const start = async (example: boolean) => {
		if (make === undefined) return;
		setSample(example);
		first.current = example ? { sample: true } : { text: text.trim() };
		const answer = await action.run(async (ctx) => {
			const chief = example ? undefined : keeper !== "" ? (keeper as SessionId) : sessionOf((await make.makeWorkspace({ kind: SessionWorkspace.name, name: t("chiefName"), input: { model } }, ctx)).workspace);
			if (there === undefined) await make.makeThing({ kind: GroundsKind.name, name: t("heading"), input: chief === undefined ? {} : { chief } }, ctx);
			return chief;
		});
		if (answer.kind === "done" && there?.can.write !== undefined) {
			const { write } = there.can;
			const { value: chief } = answer;
			await appoint.run((ctx) => (chief === undefined ? write.start({ kind: "sample" }, ctx) : write.appoint({ lane: null, session: chief }, ctx)));
			if (example) first.current = null;
		}
		if (answer.kind !== "done") first.current = null;
	};
	return (
		<div className={css.start} data-grounds-start="">
			<h1>{t("startTitle")}</h1>
			<p>{t("startWhat")}</p>
			<TextArea aria-label={t("startSay")} data-grounds-first="" onChange={(event) => setText(event.currentTarget.value)} placeholder={t("startPlaceholder")} ref={box} rows={6} value={text} />
			{noModel && <p className={css.startNeeds} data-grounds-no-model="" role="status">{t("noModel")}</p>}
			<label className={css.startWho}>{t("whoHears")} <SessionChoice choose={setKeeper} none={t("newSession")} value={keeper} /></label>
			<div className={css.startWays}>
				<Button data-grounds-begin="" disabled={make === undefined || text.trim() === "" || (keeper === "" && model === null)} hierarchy="primary" onClick={() => void start(false)} pending={action.pending && !sample}>{t("startSend")}</Button>
				<Button data-grounds-sample="" disabled={make === undefined} hierarchy="secondary" onClick={() => void start(true)} pending={action.pending && sample}>{t("startSample")}</Button>
			</div>
			<ol className={css.startNext}>
				<li>{t("startNext0")}</li>
				<li>{t("startNext1")}</li>
				<li>{t("startNext2")}</li>
				<li>{t("startNext3")}</li>
			</ol>
			<ErrorLine text={action.error ?? appoint.error} />
		</div>
	);
}
