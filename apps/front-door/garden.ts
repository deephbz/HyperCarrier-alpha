// The Garden plugin's list of gardens, as much of it as Home reads: for the session on top, what waits for you there.
// A copy of `../garden/all.ts`, because a plugin is built from its own folder only; `test/front-door.test.ts` reads
// the real one. Without that plugin nothing serves it, and Home shows no number.
import { arr, int, nul, obj, plugin, Server, str, union } from "@earendil-works/pi-roam/v1";

const Ask = obj({ id: str(), title: str(), by: union([str(), nul()]) });
const GardenCard = obj({
	garden: str(),
	session: str(),
	title: str(),
	now: union([str(), nul()]),
	asks: arr(Ask),
	parts: int(),
	done: int(),
	at: int(),
	last: str(),
});

export const AllGardens = plugin("hc.garden").remote("all", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	state: { all: arr(GardenCard) },
});
