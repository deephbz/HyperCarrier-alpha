// The Grounds plugin's list, as much of it as Home reads: for the session on top, what waits in the Grounds it keeps.
// A copy of `../grounds/all.ts`, as `garden.ts` is of the gardens'; `test/front-door.test.ts` reads the real one.
import { arr, bool, nul, obj, plugin, Server, str, union } from "@earendil-works/pi-roam/v1";

const Text = union([str(), nul()]);
const GroundsCard = obj({
	grounds: str(),
	workspace: str(),
	title: str(),
	sample: bool(),
	chief: Text,
	/** `starts`: the day it comes to the front, "" for at once; `null`: it presses nobody. */
	asks: arr(obj({ id: str(), title: str(), by: Text, from: Text, stalls: Text, starts: Text })),
});

export const AllGrounds = plugin("hc.grounds").remote("all", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	state: { all: arr(GroundsCard) },
});
