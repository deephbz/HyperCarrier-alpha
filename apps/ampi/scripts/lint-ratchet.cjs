// The per-file ratchet that lint-tests.cjs and lint-casts.cjs share. A baseline maps each kind to per-file counts. A
// file fails when its count of a kind rises above its own baseline count, whatever the other files did: a site that
// moves to another file, or a new site paid for by a deletion elsewhere, fails at its new place. A genuine move is a
// reviewed baseline edit. A count below its baseline passes, and `lowerable` names the kinds whose baseline can drop.

/** Per-kind, per-file counts of `found` (sites as `{ kind, at }`, `at` = `file:line:col`). */
function tally(found, kinds) {
	const counts = Object.fromEntries(kinds.map((kind) => [kind, {}]));
	for (const { kind, at } of found) {
		const file = at.slice(0, at.indexOf(":"));
		counts[kind][file] = (counts[kind][file] ?? 0) + 1;
	}
	return counts;
}
const total = (byFile) => Object.values(byFile ?? {}).reduce((a, b) => a + b, 0);

/** The files whose count of `kind` rose above their own baseline count. */
const rose = (counts, baseline, kind) => Object.keys(counts[kind] ?? {}).filter((file) => counts[kind][file] > (baseline[kind]?.[file] ?? 0)).sort();
/** Whether some file of `kind` sits below its baseline count. */
const below = (counts, baseline, kind) => Object.entries(baseline[kind] ?? {}).some(([file, n]) => (counts[kind]?.[file] ?? 0) < n);

/**
 * The ratchet check. `instead` maps a kind to what to write instead; `where` names the code in scope for the message.
 * Returns the counts, one failure message per kind that rose in any file, and the kinds whose baseline can drop.
 */
function check(found, baseline, kinds, instead, where = "test code") {
	const counts = tally(found, kinds);
	const failures = [], lowerable = [];
	for (const kind of kinds) {
		const now = total(counts[kind]), allowed = total(baseline[kind]);
		if (below(counts, baseline, kind)) lowerable.push(`${kind} ${allowed} -> ${now}`);
		const files = rose(counts, baseline, kind);
		if (!files.length) continue;
		const per = files.map((file) => `${file} ${counts[kind][file]}/${baseline[kind]?.[file] ?? 0}`).join(", ");
		const sites = found.filter((site) => site.kind === kind && files.includes(site.at.slice(0, site.at.indexOf(":")))).map((site) => `  ${site.at}`);
		failures.push(`${kind}: rose above the per-file baseline in ${per} (${now} in ${where}, baseline ${allowed}). Instead: ${instead[kind]}. A site moved from another file counts at its new place; move its allowance only in a reviewed baseline edit.\n${sites.join("\n")}`);
	}
	return { counts, failures, lowerable };
}

/** The baseline object for `counts`, files sorted, with `head` entries (such as launchOwners) first. */
function sorted(counts, kinds, head = {}) {
	return Object.fromEntries([...Object.entries(head), ...kinds.map((kind) => [kind, Object.fromEntries(Object.entries(counts[kind] ?? {}).sort(([a], [b]) => a.localeCompare(b)))])]);
}

module.exports = { tally, total, rose, check, sorted };
