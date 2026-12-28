import { arr, obj, Server } from "@earendil-works/pi-roam/v1";
import { GroundsCard } from "./contract.ts";
import { groundsPlugin } from "./plugin.ts";

/** Every Grounds of this Pi with what waits in it, for the Pi's owners. */
export const AllGrounds = groundsPlugin.remote("all", { version: 1, params: {}, hostAddress: () => Server(), admission: obj({}), state: { all: arr(GroundsCard) } });
