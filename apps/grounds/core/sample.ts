// An invented person's Grounds, checked like an agent's work: what a full page looks like before one has said a word.
// Nobody in it exists. Its days lie around the day it is shown.
import type { Change } from "../contract.ts";

export type Sample = { readonly change: Change; readonly publish: readonly { readonly lane: string; readonly doing: string; readonly entries: readonly Record<string, unknown>[] }[] };

const FIELDS = [
	["body", "Body", 0, 0, "Swimming, a little further each month"],
	["family", "Family", 0, 1, "A visit to plan, a play to watch"],
	["friends", "Friends", 0, 2, "Sunday soup, once a month"],
	["stall", "Tea stall", 1, 0, "The second winter, with a warm corner"],
	["pottery", "Pottery", 1, 1, "A set of twelve cups"],
	["reading", "Reading", 1, 2, "One long book at a time"],
	["allotment", "Allotment", 1, 3, "Beds are asleep until March"],
	["money", "Money", 2, 0, "The stall pays for itself since autumn"],
	["home", "Home", 2, 1, "The roof before the rain"],
	["papers", "Papers", 2, 2, "The market permit runs out"],
] as const;

export function sampleAt(today: string): Sample {
	const day = (n: number) => new Date(Date.parse(`${today}T12:00Z`) + n * 864e5).toISOString().slice(0, 10);
	const plant = (id: string, area: string, state: string, title: string, last: number, more: object = {}) => ({ id, area, kind: "project", state, title, last: day(last), source: "an invented talk", ...more });
	const matter = (id: string, area: string, state: string, title: string, last: number, more: object = {}) => ({ ...plant(id, area, state, title, last, more), kind: "matter" });
	const traces: Record<string, Record<string, number>> = {};
	for (let n = 0; n < 24; n++) traces[day(-n)] = { "s:craft": (n * 5) % 7, "s:health": n % 3 === 0 ? 2 : 0, stall: (n * 3) % 5, home: n % 4, chief: 1 };
	return {
		change: {
			why: "An invented example",
			areas: FIELDS.map(([id, name, row, col, line]) => ({ id, name, row, col, line })),
			lanes: [{ id: "stall", name: "Tea stall", area: "stall" }, { id: "home", name: "Home", area: "home" }, { id: "body", name: "Body", area: "body" }],
			rules: [
				{ id: "mornings", date: day(-40), scope: "all", by: "said", words: "Mornings are for clay. Nothing else before eleven." },
				{ id: "stall-first", date: day(-20), scope: "stall", by: "agreed", words: "Until the winter corner stands, the stall goes first.", raises: "winter-corner" },
			],
			items: [
				plant("swimming", "body", "go", "Swim across the lake in summer", -2, {
					purpose: "To reach the island and back", next: "Two evenings a week; breathing first"
				}),
				matter("hearing-test", "body", "go", "Hearing test", -9, { due: day(12) }),
				plant("visit", "family", "oth", "Aunt Odile comes for a week", -5, { next: "She looks for a train that week", due: day(24) }),
				plant("school-play", "family", "go", "Costumes for the school play", -6, { next: "Two capes are cut, one is not", due: day(9) }),
				plant("soup", "friends", "go", "Soup on the first Sunday", -11, { next: "Ask who brings bread", due: day(6) }),
				plant("letters", "friends", "idea", "Write letters again", -47),
				plant("winter-corner", "stall", "go", "A winter corner for the tea stall", -1, {
					purpose: "Guests stay when it is warm", next: "Choose the heater, then the two benches", doubt: "Whether the market allows a tent wall",
					theme: true
				}),
				plant("new-teas", "stall", "go", "Three teas for January", -4, { next: "Taste the smoked one with a guest" }),
				plant("second-stall", "stall", "stop", "A second stall in summer", -38, { next: "Not before the first one runs without me" }),
				matter("till-paper", "stall", "go", "Paper for the till", -3),
				plant("cups", "pottery", "go", "Twelve cups that belong together", -2, { purpose: "The stall should pour into its own cups", next: "Four more, then the glaze", theme: true }),
				plant("glaze", "pottery", "idea", "A glaze from ash", -35, { next: "Ask at the kiln whether ash may go in" }),
				plant("long-book", "reading", "go", "The long book about rivers", -3, { next: "Ten pages in the evening" }),
				plant("notes-kept", "reading", "stop", "Notes in one place", -60),
				plant("beds", "allotment", "stop", "Three beds for March", -45, { due: day(70) }),
				plant("shed", "allotment", "idea", "A shed from old doors", -52),
				plant("stall-books", "money", "go", "The books of the stall", -7, { next: "The autumn months are entered; December is open", due: day(18) }),
				matter("insurance", "money", "oth", "The insurance answers about the tent", -13),
				plant("roof", "home", "go", "The roof before the rain", -1, { next: "Two offers are here, one is missing" }),
				plant("kitchen-light", "home", "idea", "Better light in the kitchen", -33),
				matter("spare-key", "home", "go", "A spare key for the neighbour", -14),
				plant("permit", "papers", "go", "The market permit for next year", -2, { next: "The form is filled in; only the signature is missing" }),
				matter("passport", "papers", "stop", "The passport is good until spring", -50, { due: day(95) }),
			],
			happened: [
				{ item: "swimming", date: day(-2), text: "Twenty lengths without a stop", ref: "swimming diary" },
				{ item: "swimming", date: day(-16), text: "The teacher says: slowly, but do", ref: "a talk" },
				{ item: "winter-corner", date: day(-1), text: "Both heaters tried for an evening; notes in the brief", ref: "a talk" },
				{ item: "winter-corner", date: day(-8), text: "Guests leave after ten minutes when it is below eight degrees", ref: "counted on four evenings" },
				{ item: "winter-corner", date: day(-30), text: "The idea: a corner with a wall and a heater", ref: "a talk" },
				{ item: "cups", date: day(-2), text: "Eight of twelve are thrown", ref: "the shelf" },
				{ item: "roof", date: day(-1), text: "The second roofer came and measured", ref: "a visit" },
				{ item: "roof", date: day(-10), text: "Water in the corner room after the storm", ref: "a photo" },
			],
			slots: [
				{ id: "craft", name: "Clay and tea", words: "Make things with my hands that people use every day.", lead: "cups", strands: [["Cups", ["cups", "glaze"]], ["The stall", ["winter-corner", "new-teas"]]] },
				{ id: "health", name: "Moving", words: "Strong enough for the lake, every summer.", strands: [["Swimming", ["swimming"]]] },
				{ id: "house", name: "A dry house", words: "The roof first. Then this is finished.", ends: true, strands: [["The roof", ["roof"]]] },
			],
			sources: [{ id: "talks", name: "Talks with you", read_to: today }, { id: "post", name: "Letters and post", gap: "Paper is not read here" }],
			traces,
		},
		publish: [
			{
				lane: "stall", doing: "Comparing two heaters, and what the market allows",
				entries: [
					{
						id: "heater", kind: "choose", title: "Which heater for the winter corner?", item: "winter-corner", by: day(2), from: day(-1), time: "5 minutes", stalls: "The benches are measured for the heater",
						suggest: "The gas heater", hard: "It has to stand before the frost", soft: "The colour, and the brand",
						options: [
							{ name: "The gas heater", gain: "Warm in five minutes, works without a socket", cost: "$ 260, and a bottle every two weeks" },
							{ name: "The electric one", gain: "Quiet, no bottle", cost: "$ 180, and a cable across the path" },
						],
						brief: "## What was tried\n\nBoth stood in the corner for one evening.\n\n| Heater | Warm after | Guests stayed |\n| --- | --- | --- |\n| Gas | 5 min | 31 min |\n| Electric | 19 min | 22 min |\n\n**Not tried:** wind from the north.",
					},
					{ id: "bench-wood", kind: "decided", title: "The benches are of larch", item: "winter-corner", why: "It stands rain without paint, and the joiner has it", undo: "Tell the joiner before he cuts" },
					{ id: "counted", kind: "found", title: "Guests stay three times as long where it is warm", item: "winter-corner", text: "Counted on four evenings: 11 minutes without a heater, 31 with one.", source: "a tally on the counter", checked: "Counted by two people, who agreed" },
				],
			},
			{
				lane: "home", doing: "Waiting for the third offer for the roof",
				entries: [
					{ id: "call-roofer", kind: "do", title: "Call the third roofer", item: "roof", how: "Ask for a day before the storm season, and whether the gutter is included.\nThe two offers here are $ 4,100 and $ 4,650.", late: "The corner room gets wet again", by: day(4), from: day(0), time: "10 minutes" },
					{ id: "tarp", kind: "done", title: "A tarp lies over the corner", item: "roof", before: "Water came in at every rain", after: "Dry through the last two rains", how: "A bowl under the spot stayed empty", where: "Above the corner room", waits: "The roof itself", risk: "A strong wind may lift it" },
				],
			},
			{
				lane: "body", doing: "Keeping the swimming diary",
				entries: [{ id: "goggles", kind: "do", title: "Try on swimming goggles", item: "swimming", how: "Press them on without the strap: they should hold for a moment.", late: "Nothing breaks; the old pair lasts until spring", by: day(16), time: "30 minutes" }],
			},
		],
	};
}
