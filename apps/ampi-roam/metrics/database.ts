// Derived metadata only. The per-origin cursor, originals and deletion fence share one transaction boundary.
import { randomUUID } from "node:crypto";
import { closeSync, openSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import {
	checkValue,
	epochOf,
	invalid,
	type SessionId,
} from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import {
	type Bookmark,
	FeedBatch,
	FeedTrim,
	type MetricBucket,
	MAX_ERRORS,
	type MetricError,
	type TimelineResult,
} from "./contract.ts";

const HOUR = 3600000;
const WINDOW = 96 * HOUR;
const MAX_EVENTS = 32768;

export class MetricsDatabase {
	readonly #db: DatabaseSync;
	readonly #generation = randomUUID();

	constructor(path: string) {
		if (path !== ":memory:") closeSync(openSync(path, "a", 0o600));
		this.#db = new DatabaseSync(path);
		this.#db.exec(`
			PRAGMA journal_mode=WAL;
			CREATE TABLE IF NOT EXISTS removed(session TEXT PRIMARY KEY);
			CREATE TABLE IF NOT EXISTS cursors(session TEXT, conversation TEXT, through INTEGER, generation TEXT,
				PRIMARY KEY(session,conversation));
			CREATE TABLE IF NOT EXISTS events(session TEXT, conversation TEXT, entry INTEGER, at INTEGER, kind TEXT,
				input INTEGER, output INTEGER, cacheRead INTEGER, cacheWrite INTEGER, cost REAL,
				PRIMARY KEY(session,conversation,entry));
			CREATE INDEX IF NOT EXISTS timeline ON events(session,at DESC,entry DESC,conversation);
			CREATE INDEX IF NOT EXISTS expiry ON events(at);
		`);
		// Keep bookmarks and the 96-hour window. Older events lack the message bit;
		// only their input kind proves Coding can reveal them.
		this.#write(() => {
			const version = this.#db
				.prepare("PRAGMA user_version")
				.get()?.user_version;
			if (version === 0)
				this.#db.exec(`ALTER TABLE events ADD COLUMN addressable INTEGER;
					PRAGMA user_version=1;`);
			else if (version !== 1)
				throw new Error("Unsupported metrics index version");
		});
	}

	close() {
		this.#db.close();
	}

	prune(now = Date.now()) {
		return this.#db
			.prepare(`DELETE FROM events WHERE rowid IN
			(SELECT rowid FROM events WHERE at < ? ORDER BY at LIMIT 2048)`)
			.run(now - WINDOW).changes;
	}

	#write(work: () => void) {
		this.#db.exec("BEGIN IMMEDIATE");
		try {
			work();
			this.#db.exec("COMMIT");
		} catch (error) {
			this.#db.exec("ROLLBACK");
			throw error;
		}
	}

	bookmark(session: SessionId, conversation: ConversationKey): Bookmark | null {
		if (this.#db.prepare("SELECT 1 FROM removed WHERE session=?").get(session))
			return null;
		const row = this.#db
			.prepare(
				"SELECT generation,through FROM cursors WHERE session=? AND conversation=?",
			)
			.get(session, conversation);
		return row
			? {
					generation: String(row.generation),
					through: row.through as Bookmark["through"],
				}
			: { generation: this.#generation, through: 0 };
	}

	index(
		session: SessionId,
		batch: FeedBatch,
		now = Date.now(),
	): Bookmark | null {
		if (checkValue(FeedBatch, batch) !== undefined)
			throw invalid("args", "AmPi: invalid metrics batch");
		const { conversation, generation, after, through, events } = batch;
		const current = this.bookmark(session, conversation);
		if (!current || current.generation !== generation) return null;
		if (
			through < after ||
			events.some((e) => e.entry <= after || e.entry > through)
		)
			throw invalid("args", "AmPi: invalid metrics range");
		if (after > current.through || through <= current.through) return current;
		this.#write(() => {
			const insert =
				this.#db.prepare(`INSERT INTO events(session,conversation,entry,at,kind,input,output,cacheRead,cacheWrite,cost,addressable)
				VALUES(?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(session,conversation,entry) DO NOTHING`);
			for (const { entry, at, kind, usage, addressable } of events) {
				// Allow small worker clock skew, but never let an arbitrary future timestamp defeat retention.
				if (
					entry <= current.through ||
					at < now - WINDOW ||
					at > now + 5 * 60_000
				)
					continue;
				insert.run(
					session,
					conversation,
					entry,
					at,
					kind,
					usage?.input ?? null,
					usage?.output ?? null,
					usage?.cacheRead ?? null,
					usage?.cacheWrite ?? null,
					usage?.cost ?? null,
					addressable === undefined ? null : Number(addressable),
				);
			}
			this.#db
				.prepare(
					`INSERT INTO cursors VALUES(?,?,?,?) ON CONFLICT(session,conversation) DO UPDATE SET through=excluded.through`,
				)
				.run(session, conversation, through, generation);
		});
		return { generation, through };
	}

	trim(session: SessionId, trim: FeedTrim): Bookmark | null {
		if (checkValue(FeedTrim, trim) !== undefined)
			throw invalid("args", "AmPi: invalid metrics trim");
		const { conversation, bookmark, through } = trim;
		const current = this.bookmark(session, conversation);
		if (
			!current ||
			current.generation !== bookmark.generation ||
			current.through !== bookmark.through
		)
			return null;
		if (through >= current.through)
			throw invalid("args", "AmPi: trim must move backwards");
		const generation = randomUUID();
		this.#write(() => {
			this.#db
				.prepare(
					"DELETE FROM events WHERE session=? AND conversation=? AND entry>?",
				)
				.run(session, conversation, through);
			this.#db
				.prepare(
					"UPDATE cursors SET through=?,generation=? WHERE session=? AND conversation=?",
				)
				.run(through, generation, session, conversation);
		});
		return { generation, through };
	}

	remove(session: SessionId) {
		this.#write(() => {
			this.#db.prepare("INSERT OR IGNORE INTO removed VALUES(?)").run(session);
			this.#db.prepare("DELETE FROM cursors WHERE session=?").run(session);
			this.#db.prepare("DELETE FROM events WHERE session=?").run(session);
		});
	}

	timeline(sessions: readonly SessionId[], now = Date.now()): TimelineResult {
		const from = epochOf(now - WINDOW),
			to = epochOf(now);
		const buckets: MetricBucket[] = [];
		const errors: MetricError[] = [];
		let truncated = false;
		// Limit BEFORE aggregation. An active session cannot force a scan of the entire retained history.
		const query = this.#db.prepare(`WITH recent AS MATERIALIZED (
			SELECT *, (at / 3600000)*3600000 AS hour, coalesce(addressable,kind='input') AS link
			FROM events INDEXED BY timeline
			WHERE session=? AND at BETWEEN ? AND ? ORDER BY at DESC,entry DESC,conversation LIMIT ?
		), ranked AS (
			SELECT *, row_number() OVER newest AS rank, sum(link) OVER newest AS message_rank
			FROM recent WINDOW newest AS (PARTITION BY conversation,hour ORDER BY at DESC,entry DESC
				ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW)
		)
		SELECT session,conversation,hour,max(at) AS at,max(CASE WHEN rank=1 THEN entry END) AS entry,
			max(CASE WHEN link AND message_rank=1 THEN entry END) AS message,
			json_group_array(json_array(entry,at)) FILTER (WHERE kind='error') AS failures,
			count(*) AS events,sum(kind='input') AS inputs,sum(kind='assistant') AS assistants,
			sum(kind='tool') AS tools,sum(kind='error') AS errors,
			coalesce(sum(input),0) AS input,coalesce(sum(output),0) AS output,
			coalesce(sum(cacheRead),0) AS cacheRead,coalesce(sum(cacheWrite),0) AS cacheWrite,
			total(cost) AS cost,count(input) AS usageCount,count(cost) AS costCount
		FROM ranked GROUP BY conversation,hour ORDER BY at DESC,conversation LIMIT 2049`);
		const unique = new Set(sessions);
		const budget = Math.floor(MAX_EVENTS / Math.max(1, unique.size));
		scan: for (const session of unique) {
			let scanned = 0;
			for (const row of query.iterate(session, from, to, budget)) {
				if (buckets.length === 2048) {
					truncated = true;
					break scan;
				}
				const { failures, message, ...bucket } = row as Omit<
					MetricBucket,
					"message"
				> & {
					failures: string;
					message: MetricBucket["entry"] | null;
				};
				scanned += bucket.events;
				buckets.push(message === null ? bucket : { ...bucket, message });
				// Project from the same bounded rows as the counts; never rescan the index for historical failures.
				if (bucket.errors) {
					const pairs = JSON.parse(failures) as [
						MetricError["entry"],
						MetricError["at"],
					][];
					for (const [entry, at] of pairs)
						errors.push({
							session,
							conversation: bucket.conversation,
							entry,
							at,
						});
				}
			}
			if (scanned === budget) truncated = true;
		}
		errors.sort(
			(a, b) =>
				b.at - a.at ||
				b.entry - a.entry ||
				a.session.localeCompare(b.session) ||
				a.conversation.localeCompare(b.conversation),
		);
		return {
			from,
			to,
			truncated,
			buckets,
			errors: errors.slice(0, MAX_ERRORS),
			errorsTruncated: truncated || errors.length > MAX_ERRORS,
		};
	}
}
