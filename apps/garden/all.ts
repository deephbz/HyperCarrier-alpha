import { arr, obj, Server } from "@earendil-works/pi-roam/v1";
import { GardenCard } from "./contract.ts";
import { gardenPlugin } from "./plugin.ts";

/** Every garden of this Pi, for the Pi's owners. */
export const AllGardens = gardenPlugin.remote("all", { version: 1, params: {}, hostAddress: () => Server(), admission: obj({}), state: { all: arr(GardenCard) } });
