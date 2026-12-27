import assert from "node:assert/strict";
import { test } from "node:test";
import type { EpochMs, RolePlaceRow } from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { directoryOf, filterSessions } from "../directory.ts";

function row(
	id: string,
	name: string,
	at: number,
	parent?: RolePlaceRow,
): RolePlaceRow {
	const workspace = ids.workspace(id);
	return {
		workspace,
		name,
		role: "editor",
		kind: parent ? SessionWorkspace.name : Project.name,
		path: [...(parent?.path ?? []), { workspace, name }],
		activity: {
			madeAt: 1 as EpochMs,
			touchedAt: at as EpochMs,
			attention: "none",
		},
	};
}

test("active sessions lift their own project, not a namesake; search respects project identity", () => {
	const a = row("alpha", "Lab", 10),
		b = row("beta", "Lab", 5);
	const one = row("one", "Deploy", 15, a),
		two = row("two", "Deploy", 20, b);
	const { projects, sessions } = directoryOf([a, b, one, two]);
	assert.deepEqual(projects, [b, a]);
	assert.deepEqual(filterSessions(sessions, undefined, " LAB "), [two, one]);
	assert.deepEqual(filterSessions(sessions, a, "dep"), [one]);
});
