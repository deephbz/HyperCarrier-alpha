// What Home, the rail and the key read of the top session, each through the page's shared holds.
import type { SessionId } from "@earendil-works/pi-roam/v1";
import { CodingApp } from "@earendil-works/pi-roam/v1/coding";
import {
	ChatBubbleIcon,
	type Command,
	type Target,
	useHeld,
	useLinks,
	useMe,
	useMessages,
	useWorkspace,
} from "@earendil-works/pi-roam/v1/web";
import { markOf } from "@earendil-works/pi-roam/v1/web/sessions";
import { useEffect, useState } from "react";
import { type Front, FrontDoor } from "./contract.ts";
import { AllGardens } from "./garden.ts";
import { AllGrounds } from "./grounds.ts";
import { messages } from "./messages.ts";
import { homePlugin } from "./plugin.ts";
import { countOn, localDay } from "./waiting.ts";

export const OpenTop: Command = {
	id: homePlugin.id("open-top"),
	title: messages.message("open"),
	searchTerms: [messages.message("openAlso")],
	icon: ChatBubbleIcon,
	priority: 2,
	keys: [{ key: "mod+j", platform: "mac" }],
};

const FRONT = ["front"] as const;
const GARDENS = ["all"] as const;
const FACTS = ["info", "activity"] as const;
const NO_MARKS = {};

/** The settings: `undefined` while they load, `null` for a reader who is no owner. */
export function useFront(): Front | null | undefined {
	const me = useMe();
	const owner = me?.kind === "person" && me.owner;
	const hold = useHeld(FrontDoor, owner ? {} : undefined, FRONT);
	if (hold.kind === "ready") return hold.held.data.front;
	if (me === undefined) return undefined;
	return owner && hold.kind === "loading" ? undefined : null;
}

/** The top session: `gone` once the Pi said that it can't be opened, `unknown` while nothing sure can be said of it. */
export type Top = {
	readonly title: string;
	readonly href: string;
	readonly target: Target;
	readonly state: "unknown" | "gone" | "working" | "failed" | "idle";
	/** How many asks wait; `undefined` while that isn't known. */
	readonly waiting: number | undefined;
};

export function useTop(front: Front | null | undefined): Top | undefined {
	const { t } = useMessages(messages);
	const links = useLinks();
	const top = front?.top;
	const hold = useWorkspace(top ? (top.session as SessionId) : undefined, FACTS);
	const today = useToday();
	// Refused or not served without their plugins: then there is no number.
	const gardens = useHeld(AllGardens, top && !top.board ? {} : undefined, GARDENS);
	const grounds = useHeld(AllGrounds, top && !top.board ? {} : undefined, GARDENS);
	if (!top) return undefined;
	const target: Target = { kind: "workspace", workspace: top.session as SessionId };
	const garden = gardens.kind === "ready" ? gardens.held.data.all.find(({ session }) => session === top.session) : undefined;
	// The Grounds it keeps holds every ask; its garden, only its own. An invented example asks nothing.
	const kept = grounds.kind === "ready" ? grounds.held.data.all.find(({ chief, sample }) => chief === top.session && !sample) : undefined;
	const pressing = kept?.asks.flatMap(({ starts }) => starts ?? []);
	const own = pressing === undefined ? garden?.asks.length : countOn(pressing, today);
	return {
		title: top.title ?? t("top"),
		href: links.href(target, { kind: "app", app: CodingApp }),
		target,
		state: stateOf(hold),
		waiting: top.board ? (top.asks === null ? undefined : countOn(top.asks, today)) : own,
	};
}

function stateOf(hold: ReturnType<typeof useWorkspace<typeof FACTS>>): Top["state"] {
	if (hold.kind === "unavailable") return "gone";
	if (hold.kind !== "ready") return "unknown";
	const { info, activity } = hold.held.data;
	if (!info.present) return "gone";
	const mark = markOf({ attention: activity.attention, summary: activity.summary, marks: NO_MARKS });
	return mark === "unread" ? "idle" : mark;
}

/** The reader's day, turning at their midnight. */
function useToday(): string {
	const [day, setDay] = useState(() => localDay(new Date()));
	useEffect(() => {
		const timer = setInterval(() => setDay(localDay(new Date())), 60_000);
		return () => clearInterval(timer);
	}, []);
	return day;
}
