import {
  type DeletionRecord,
  DurableRecord,
  Internal,
  isItemId,
  RECORD_SCHEMA_VERSION,
  type SharingRecord,
  Unavailable,
  VersionConflict,
  type VersionRecord,
  type Visibility,
} from "@keepstuff/core";
import * as Cause from "effect/Cause";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { fromStorage, inBucket } from "./bucket.ts";
import { all, batch, first, run } from "./database.ts";
import { type FileRow, toStoredFile } from "./files.ts";
import { now, StoreFault } from "./state.ts";
import { confirmCleanup, isLatestCleanup } from "./system-state.ts";

/**
 * The journal keeps a second copy of what must survive losing or rewinding D1: every version,
 * the sharing history, deletions and revoked tokens. Writing it never decides whether an operation succeeded.
 * Records that could not be written stay marked in D1 until the hourly job catches up.
 */
export const JOURNAL = {
  versions: "journal/versions/",
  sharing: "journal/sharing/",
  deletions: "journal/deletions/",
  revocations: "journal/revocations/",
} as const;

const RETRY_BATCH = 100;
/** Zero-padded so that listing keys returns revisions in order. */
const sequence = (value: number) => String(value).padStart(8, "0");
/** Null for every other way to write it, which may hide that there are two records of a number. */
const numberOf = (text = "") => {
  const value = Number(text);
  return value > 0 && Number.isSafeInteger(value) && sequence(value) === text ? value : null;
};

export function journalKey(record: DurableRecord): string {
  switch (record.type) {
    case "version":
      return `${JOURNAL.versions}${record.itemId}/${sequence(record.version)}.json`;
    case "sharing":
      return `${JOURNAL.sharing}${record.itemId}/${sequence(record.revision)}.json`;
    case "deletion":
      return `${JOURNAL.deletions}${record.itemId}.json`;
  }
}

/**
 * What tells a record from another one with the same number, stored so that listing shows it. Older
 * records lack it.
 */
const markOf = (record: DurableRecord) => {
  if (record.type === "version") return record.fingerprint;
  if (record.type !== "sharing") return null;
  const { visibility, publicId } = record;
  return visibility === "private" ? visibility : `${visibility}:${publicId}`;
};
/** The same for the decision that D1 has. */
const MARK_OF_SHARING = `CASE visibility WHEN 'private' THEN visibility
                         ELSE visibility || ':' || COALESCE(public_id, 'null') END`;

const put = (key: string, value: unknown, options?: R2PutOptions) =>
  inBucket(
    (bucket): Promise<R2Object | null> =>
      bucket.put(key, JSON.stringify(value), {
        httpMetadata: { contentType: "application/json" },
        ...options,
      }),
  );
/** Succeeds with null if `onlyIf` did not hold, and then nothing was written. */
const putRecord = (record: DurableRecord, onlyIf?: R2PutOptions["onlyIf"]) => {
  const mark = markOf(record);
  return put(journalKey(record), record, {
    ...(mark && { customMetadata: { mark } }),
    ...(onlyIf && { onlyIf }),
  });
};
const IF_ABSENT = new Headers({ "If-None-Match": "*" });

const decodeRecord = Schema.decodeUnknownOption(Schema.fromJsonString(DurableRecord));

/** Reads a record. A download may fail. Null means that the content makes no sense. */
export const parseRecord = (object: R2ObjectBody) =>
  Effect.map(
    fromStorage(() => object.text()),
    (text) => Option.getOrNull(decodeRecord(text)),
  );

/**
 * A version may be written again, but never replaced by another one. That happens only when D1 was
 * rewound and its version numbers were used again, and then this record is the last trace.
 */
export const findVersionRecord = Effect.fn("findVersionRecord")(function* (record: VersionRecord) {
  const key = journalKey(record);
  const existing = yield* inBucket((bucket) => bucket.get(key));
  if (!existing) return null;
  const stored = yield* parseRecord(existing);
  const isSame =
    stored?.type === "version" &&
    journalKey(stored) === key &&
    stored.fingerprint === record.fingerprint;
  if (!isSame) {
    return yield* new VersionConflict({ message: `${key} holds a different version` });
  }
  return existing;
});

/**
 * Finds a version that a rebuild would add to an item, now or after D1 was lost. Another one with a
 * number that D1 has counts as well, and so does one that makes no sense. Fails if that cannot be
 * told: at a name that stops a rebuild as well, or if storage did not answer.
 */
export const findUnknownVersion = Effect.fn("findUnknownVersion")(function* (itemId: string) {
  let cursor: string | undefined;
  do {
    const page: Listing = yield* listRecords("versions", cursor, `${itemId}/`);
    const [odd] = page.unreadable;
    if (odd) return yield* unreadableRecord(odd);
    const bare = page.records.filter(([, , mark]) => mark === null);
    yield* Effect.forEach(bare, (record) => giveMark("versions", record), GIVING_MARKS);
    if (bare.some(([, , mark]) => mark === null)) {
      const message = `The versions of "${itemId}" in the journal could not be compared. Try again`;
      return yield* new Unavailable({ message });
    }
    const unknown = yield* first<{ version: number }>(
      `SELECT record.value ->> 1 AS version FROM json_each(?2) AS record
       WHERE NOT EXISTS (SELECT 1 FROM versions
         WHERE item_id = ?1 AND version = record.value ->> 1 AND fingerprint = record.value ->> 2)
       LIMIT 1`,
      itemId,
      JSON.stringify(page.records),
    );
    if (unknown) return unknown.version;
    cursor = page.cursor;
  } while (cursor);
  return null;
});

const writeVersionRecord = Effect.fn("writeVersionRecord")(function* (record: VersionRecord) {
  const existing = yield* findVersionRecord(record);
  const unchanged = existing ? { etagMatches: existing.etag } : IF_ABSENT;
  if (!(yield* putRecord(record, unchanged))) {
    const message = `${journalKey(record)} changed while it was being written`;
    return yield* new StoreFault({ message });
  }
});

export type VersionRow = {
  title: string;
  summary: string;
  tags: string;
  fingerprint: string;
  published_at: string;
  published_by: string;
};
export type SharingRow = {
  id: string;
  public_id: string | null;
  visibility: Visibility;
  sharing_revision: number;
};
/**
 * Its revision alone does not identify a decision. Once one is dropped because the journal is ahead
 * of D1, the next one can have the same number.
 */
export type SharingDecision = Omit<SharingRow, "id">;
type DeletionRow = { id: string; latest_version: number; deleted_at: string; deleted_by: string };

export const recordOf = {
  sharing: (row: SharingRow): SharingRecord => ({
    schemaVersion: RECORD_SCHEMA_VERSION,
    type: "sharing",
    itemId: row.id,
    revision: row.sharing_revision,
    visibility: row.visibility,
    publicId: row.public_id,
  }),
  deletion: (row: DeletionRow): DeletionRecord => ({
    schemaVersion: RECORD_SCHEMA_VERSION,
    type: "deletion",
    itemId: row.id,
    latestVersion: row.latest_version,
    deletedAt: row.deleted_at,
    deletedBy: row.deleted_by,
  }),
};

export const journalVersion = Effect.fn("journalVersion")(function* (
  itemId: string,
  version: number,
) {
  // Read at once. If D1 goes back in time and uses the number again, the files are of another one.
  const [versions, files] = yield* batch([
    [
      `SELECT title, summary, tags, fingerprint, published_at, published_by
       FROM versions WHERE item_id = ?1 AND version = ?2`,
      itemId,
      version,
    ],
    [
      `SELECT f.kind, f.path, f.sha256, b.size, f.media_type, b.r2_key
       FROM version_files f JOIN blobs b ON b.sha256 = f.sha256
       WHERE f.item_id = ?1 AND f.version = ?2 ORDER BY f.kind, f.path`,
      itemId,
      version,
    ],
  ]);
  const row = versions?.[0] as VersionRow | undefined;
  if (!row) return;

  yield* writeVersionRecord({
    schemaVersion: RECORD_SCHEMA_VERSION,
    type: "version",
    itemId,
    version,
    title: row.title,
    summary: row.summary,
    tags: JSON.parse(row.tags),
    fingerprint: row.fingerprint,
    publishedAt: row.published_at,
    publishedBy: row.published_by,
    files: ((files ?? []) as (FileRow & { r2_key: string })[]).map((file) => ({
      ...toStoredFile(file),
      r2Key: file.r2_key,
    })),
  });
  // D1 may have gone back in time meanwhile, and have another version with this number by now.
  yield* run(
    `UPDATE versions SET journaled_at = ?3
     WHERE item_id = ?1 AND version = ?2 AND fingerprint = ?4`,
    itemId,
    version,
    yield* now,
    row.fingerprint,
  );
});

/**
 * Writes the current sharing. If the journal is ahead, D1 was restored and not rebuilt since. Then
 * a withdrawal moves behind everything the journal knows. Anything else may show what was withdrawn
 * after the restore point, so it is dropped, and D1 stays behind the journal until a rebuild.
 *
 * Returns the revision it was written as, or null if there was nothing to write. With `only`,
 * that is so for every other decision.
 */
export const journalSharing = Effect.fn("journalSharing")(function* (
  itemId: string,
  only: SharingDecision | null = null,
) {
  const row = yield* first<SharingRow>(
    `SELECT id, public_id, visibility, sharing_revision FROM items
     WHERE id = ?1 AND sharing_revision > sharing_journaled
       AND (?2 IS NULL OR (sharing_revision = ?2 AND visibility = ?3 AND public_id IS ?4))`,
    itemId,
    only?.sharing_revision ?? null,
    only?.visibility ?? null,
    only?.public_id ?? null,
  );
  if (!row) return null;
  const last = yield* findLastSharing(itemId);
  const isAhead = last !== null && !(yield* isWritten(last, row));
  const isWithdrawal = row.visibility === "private";
  let revision = row.sharing_revision;
  if (isAhead) revision = isWithdrawal ? last.revision + 1 : Math.min(revision, last.revision - 1);

  /** Changes nothing once D1 holds another decision, whether that is a later or an earlier one. */
  const update = (change: string, current: number) =>
    run(
      `UPDATE items SET ${change}
       WHERE id = ?1 AND sharing_revision = ?3 AND visibility = ?4 AND public_id IS ?5`,
      itemId,
      revision,
      current,
      row.visibility,
      row.public_id,
    );
  if (revision !== row.sharing_revision) {
    const changes = yield* update("sharing_revision = ?2", row.sharing_revision);
    if (changes === 0) {
      return yield* new StoreFault({
        message: "The sharing changed while it was being written",
      });
    }
  }
  if (!isAhead || isWithdrawal) {
    const record = recordOf.sharing({ ...row, sharing_revision: revision });
    // If the first answer got lost, the record is there already.
    if (last?.revision !== revision && !(yield* putRecord(record, IF_ABSENT))) {
      const message = `${journalKey(record)} appeared while it was being written`;
      return yield* new StoreFault({ message });
    }
  }
  yield* update("sharing_journaled = MAX(sharing_journaled, ?2)", revision);
  if (isAhead && !isWithdrawal) {
    return yield* new StoreFault({ message: "The database has to be rebuilt first" });
  }
  return revision;
});

/**
 * Writes a decision if that is still to be done, and fails unless it is the last one in the journal
 * then. If nothing marks it as pending, it may also have been dropped, or be over.
 */
export const confirmSharing = Effect.fn("confirmSharing")(function* (
  itemId: string,
  decision: SharingDecision,
) {
  if ((yield* journalSharing(itemId, decision)) !== null) return;
  const row = yield* first<SharingRow>(
    "SELECT id, public_id, visibility, sharing_revision FROM items WHERE id = ?1",
    itemId,
  );
  const last = yield* findLastSharing(itemId);
  // Its number may be another one by now.
  if (row && last && isSameAccess(row, decision) && (yield* findRecordOf(last, row))) return;
  return yield* new StoreFault({ message: "The journal does not have this decision" });
});

/** Tells whether the same people can see an item, in the same way. */
export const isSameAccess = (a: SharingDecision, b: SharingDecision) =>
  a.visibility === b.visibility && a.public_id === b.public_id;

export type LastSharing = { key: string; revision: number };

/** Tells whether the journal has nothing that D1 lacks: at most this very decision. */
const isWritten = (last: LastSharing, row: SharingRow) =>
  last.revision < row.sharing_revision
    ? Effect.succeed(true)
    : Effect.map(findRecordOf(last, row), (record) => record !== null);

/** Null if the record is about anything else. That of a withdrawal may still name the old key. */
const findRecordOf = Effect.fn("findRecordOf")(function* (last: LastSharing, row: SharingRow) {
  if (last.revision !== row.sharing_revision) return null;
  const object = yield* inBucket((bucket) => bucket.get(last.key));
  const stored = object && (yield* parseRecord(object));
  const isSame =
    stored?.type === "sharing" &&
    journalKey(stored) === last.key &&
    markOf(stored) === markOf(recordOf.sharing(row));
  return isSame ? object : null;
});

/** Writes a withdrawal of an item that D1 does not know. */
export const journalForgotten = Effect.fn("journalForgotten")(function* (record: SharingRecord) {
  if (yield* putRecord(record, IF_ABSENT)) return;
  const message = `${journalKey(record)} appeared while it was being written`;
  return yield* new StoreFault({ message });
});

/** Finds the last decision the journal has about an item, and keys that are no name of a record. */
export const listSharing = Effect.fn("listSharing")(function* (itemId: string) {
  let last: LastSharing | null = null;
  const unreadable: string[] = [];
  let cursor: string | undefined;
  do {
    const page: R2Objects = yield* inBucket((bucket) =>
      bucket.list({ prefix: `${JOURNAL.sharing}${itemId}/`, cursor }),
    );
    for (const { key } of page.objects) {
      // Not by the order of the keys, which is another one from nine digits on.
      const revision = numberOf(LISTED.sharing.key.exec(key)?.[2]);
      if (revision === null) unreadable.push(key);
      else if (!last || revision > last.revision) last = { key, revision };
    }
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return { last: last as LastSharing | null, unreadable };
});
export const findLastSharing = (itemId: string) =>
  Effect.map(listSharing(itemId), ({ last }) => last);

/** Stops a rebuild: skipping a damaged record could bring back what it withdrew. */
export const unreadableRecord = (key: string) =>
  new Internal({ message: `Journal record ${key} is not readable` });

export const journalDeletion = Effect.fn("journalDeletion")(function* (itemId: string) {
  const row = yield* first<DeletionRow>(
    `SELECT id, latest_version, deleted_at, deleted_by FROM items
     WHERE id = ?1 AND deleted_at IS NOT NULL`,
    itemId,
  );
  if (!row) return;
  yield* putRecord(recordOf.deletion(row));
  yield* run("UPDATE items SET tombstoned_at = ?2 WHERE id = ?1", itemId, yield* now);
});

const revocationKey = (tokenId: string) => `${JOURNAL.revocations}${tokenId}.json`;

/**
 * Restoring D1 to an earlier time would let a revoked token in again. R2 remembers it. The name of
 * the record is all that counts, so it also works if the rest is damaged.
 */
export const journalRevocation = Effect.fn("journalRevocation")(function* (tokenId: string) {
  yield* put(revocationKey(tokenId), { schemaVersion: RECORD_SCHEMA_VERSION, tokenId });
  yield* run(
    "UPDATE api_tokens SET revocation_journaled_at = ?2 WHERE id = ?1",
    tokenId,
    yield* now,
  );
});

export const isRevocationJournaled = (tokenId: string) =>
  Effect.map(
    inBucket((bucket) => bucket.head(revocationKey(tokenId))),
    (object) => object !== null,
  );

/** Revokes the tokens of a page of records. That is always right, because nothing undoes it. */
export const applyRevocations = Effect.fn("applyRevocations")(function* (cursor?: string) {
  const page = yield* listRecords("revocations", cursor);
  yield* run(
    `UPDATE api_tokens SET revoked_at = COALESCE(revoked_at, ?2), revocation_journaled_at = ?2
     WHERE id IN (SELECT value FROM json_each(?1))
       AND (revoked_at IS NULL OR revocation_journaled_at IS NULL)`,
    JSON.stringify(page.records.map(([id]) => id)),
    yield* now,
  );
  return { processed: page.records.length, unreadable: page.unreadable, cursor: page.cursor };
});

type RecordType = DurableRecord["type"] | "revocation";
type ListedRecord = [id: string, number: number, mark: string | null];
type Listing = { records: ListedRecord[]; unreadable: string[]; cursor: string | undefined };

/** Runs a journal write that must not fail the operation it belongs to. */
export const attemptJournal = <A, E, R>(
  record: RecordType,
  itemId: string,
  write: Effect.Effect<A, E, R>,
): Effect.Effect<Option.Option<A>, never, R> =>
  write.pipe(
    Effect.map(Option.some),
    Effect.catchCause((cause) =>
      Effect.as(
        Console.error({ event: "journal_failed", record, itemId, error: Cause.pretty(cause) }),
        Option.none(),
      ),
    ),
  );

/** The same, for those who only need to know whether it worked. */
export const tryJournal = <A, E, R>(
  record: RecordType,
  itemId: string,
  write: Effect.Effect<A, E, R>,
) => Effect.map(attemptJournal(record, itemId, write), Option.isSome);

const PENDING = {
  versions: `SELECT v.item_id AS id, v.version FROM versions v JOIN items i ON i.id = v.item_id
             WHERE v.journaled_at IS NULL AND i.deleted_at IS NULL`,
  sharing: `SELECT id FROM items WHERE sharing_revision > sharing_journaled AND deleted_at IS NULL`,
  deletions: `SELECT id FROM items WHERE deleted_at IS NOT NULL AND tombstoned_at IS NULL`,
  revocations: `SELECT id FROM api_tokens
                WHERE revoked_at IS NOT NULL AND revocation_journaled_at IS NULL`,
};

/** Writes the records that an earlier operation could not. Withdrawals go first. */
export const retryPendingJournal = Effect.fn("retryPendingJournal")(function* () {
  const pending = <Row extends { id: string }>(sql: string) =>
    all<Row>(`${sql} LIMIT ${RETRY_BATCH}`);

  let failed = 0;
  for (const { id } of yield* pending(PENDING.revocations)) {
    if (!(yield* tryJournal("revocation", id, journalRevocation(id)))) failed++;
  }
  for (const { id } of yield* pending(PENDING.deletions)) {
    if (!(yield* tryJournal("deletion", id, journalDeletion(id)))) failed++;
  }
  for (const { id } of yield* pending(PENDING.sharing)) {
    if (!(yield* tryJournal("sharing", id, journalSharing(id)))) failed++;
  }
  for (const { id, version } of yield* pending<{ id: string; version: number }>(PENDING.versions)) {
    if (!(yield* tryJournal("version", id, journalVersion(id, version)))) failed++;
  }
  return { failed };
});

const countOf = (...queries: string[]) =>
  queries.map((sql) => `(SELECT COUNT(*) FROM (${sql}))`).join(" + ");

export const countPendingJournal = Effect.fn("countPendingJournal")(function* () {
  const sql = `SELECT ${countOf(...Object.values(PENDING))} AS total`;
  return (yield* first<{ total: number }>(sql))?.total ?? 0;
});

/** SQL that counts what must be in the journal before older records may count. */
export const PENDING_WITHDRAWALS = countOf(PENDING.revocations, PENDING.deletions, PENDING.sharing);

export const confirmWithdrawals = Effect.fn("confirmWithdrawals")(function* () {
  const row = yield* first<{ total: number }>(`SELECT ${PENDING_WITHDRAWALS} AS total`);
  if (!row?.total) return;
  return yield* new Unavailable({
    message: "Some withdrawals are not in the journal yet. Try again",
  });
});

/** Finds the item of a record, unless it was deleted, which settles every other record. */
const unlessItem = (condition: string) => `
  NOT EXISTS (SELECT 1 FROM items i WHERE i.id = record.value ->> 0
                AND (i.deleted_at IS NOT NULL OR (${condition})))`;

const LISTED = {
  revocations: {
    key: /^journal\/revocations\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})()\.json$/,
    unknown: `EXISTS (SELECT 1 FROM api_tokens t
                      WHERE t.id = record.value ->> 0 AND t.revoked_at IS NULL)`,
  },
  deletions: {
    key: /^journal\/deletions\/([a-z0-9-]+)()\.json$/,
    unknown: unlessItem("false"),
  },
  sharing: {
    key: /^journal\/sharing\/([a-z0-9-]+)\/(\d+)\.json$/,
    // Nothing can be shared of an item without versions. If D1 has lost those, their own records
    // say so. If the journal has lost them too, no rebuild can ever apply this one. Without a mark,
    // the same number says nothing yet.
    unknown: `EXISTS (SELECT 1 FROM items i
                      WHERE i.id = record.value ->> 0 AND i.deleted_at IS NULL
                        AND i.latest_version > 0
                        AND (i.sharing_revision < record.value ->> 1
                             OR (i.sharing_revision = record.value ->> 1
                                 AND record.value ->> 2 IS NOT NULL
                                 AND ${MARK_OF_SHARING} IS NOT record.value ->> 2)))`,
  },
  versions: {
    // Longer numbers would be sorted, and replayed, before the ones that they follow.
    key: /^journal\/versions\/([a-z0-9-]+)\/(\d{8})\.json$/,
    // A record D1 has not confirmed may describe another version with the same number.
    unknown: unlessItem(`EXISTS (
      SELECT 1 FROM versions v WHERE v.item_id = i.id
        AND v.version = record.value ->> 1 AND v.journaled_at IS NOT NULL
        AND v.fingerprint = COALESCE(record.value ->> 2, v.fingerprint))`),
  },
};
/** Versions that the journal has of a deleted item, and D1 has not. They are kept until its purge. */
const KEPT_VERSION = `EXISTS (
  SELECT 1 FROM items i
  WHERE i.id = record.value ->> 0 AND i.deleted_at IS NOT NULL AND i.purged_at IS NULL
    AND NOT EXISTS (
      SELECT 1 FROM versions v WHERE v.item_id = i.id AND v.version = record.value ->> 1
        AND (v.fingerprint = record.value ->> 2
             OR (record.value ->> 2 IS NULL AND v.journaled_at IS NOT NULL))))`;
const LISTED_NAMES = ["revocations", "deletions", "sharing", "versions"] as const;
export const isRecordName = (key: string) =>
  LISTED_NAMES.some((name) => LISTED[name].key.test(key));

/** Finds whatever is next to the journal's own folders. */
export const listUnknownFolders = Effect.gen(function* () {
  const known = new Set<string>(Object.values(JOURNAL));
  const unknown: string[] = [];
  let cursor: string | undefined;
  do {
    const page: R2Objects = yield* inBucket((bucket) =>
      bucket.list({ prefix: "journal/", delimiter: "/", cursor }),
    );
    const names = [...page.delimitedPrefixes, ...page.objects.map(({ key }) => key)];
    unknown.push(...names.filter((name) => !known.has(name)));
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return unknown;
});

/** After an update from before there were marks, all records lack one. Each run gives it to a few. */
const MARKS_PER_RUN = 100;
const GIVING_MARKS = { concurrency: 10, discard: true } as const;
/** Matches no decision and no version. */
const UNREADABLE = "unreadable";

const keyOfListed = (name: "versions" | "sharing", id: string, number: number) =>
  `${JOURNAL[name]}${id}/${sequence(number)}.json`;

/**
 * Records are told apart by a mark that the listing shows. One from before there was any is written
 * again, as it is, with its mark. If that fails, it stays without for now.
 */
const giveMark = Effect.fn("giveMark")(function* (
  name: "versions" | "sharing",
  listed: ListedRecord,
) {
  const [id, number] = listed;
  const key = keyOfListed(name, id, number);
  const write = Effect.gen(function* () {
    const object = yield* inBucket((bucket) => bucket.get(key));
    if (!object) return;
    const text = yield* fromStorage(() => object.text());
    const record = Option.getOrNull(decodeRecord(text));
    const mark = record && journalKey(record) === key ? markOf(record) : null;
    if (mark === null) {
      listed[2] = UNREADABLE;
      return;
    }
    const written = yield* inBucket((bucket) =>
      bucket.put(key, text, {
        httpMetadata: object.httpMetadata,
        customMetadata: { mark },
        onlyIf: { etagMatches: object.etag },
      }),
    );
    if (written) listed[2] = mark;
  });
  yield* tryJournal(name === "versions" ? "version" : "sharing", id, write);
});

/**
 * Counts journal records that D1 does not know. Any at all means D1 was lost or rewound and not
 * rebuilt yet. Files that look unused may then belong to versions D1 has forgotten. Keys that are
 * no name of a record count as well, because nobody knows what they are about. Those that still lack
 * a mark cannot be compared yet.
 */
export const compareRecords = Effect.fn("compareRecords")(function* () {
  const unreadable = yield* listUnknownFolders;
  const damaged: string[] = [];
  let [unknown, kept, unmarked, marksLeft] = [0, 0, 0, MARKS_PER_RUN];
  for (const name of LISTED_NAMES) {
    let cursor: string | undefined;
    do {
      const page = yield* listRecords(name, cursor);
      if (name === "versions" || name === "sharing") {
        const bare = page.records.filter(([, , mark]) => mark === null);
        const next = bare.splice(0, marksLeft);
        yield* Effect.forEach(next, (record) => giveMark(name, record), GIVING_MARKS);
        marksLeft -= next.length;
        const odd = next.filter(([, , mark]) => mark === UNREADABLE);
        damaged.push(...odd.map(([id, number]) => keyOfListed(name, id, number)));
        unmarked += bare.length + next.filter(([, , mark]) => mark === null).length;
      }
      // D1 is asked after R2 was listed, so an operation finishing in between is known to both.
      const row = yield* first<{ unknown: number; kept: number }>(
        `SELECT COUNT(*) FILTER (WHERE ${LISTED[name].unknown}) AS unknown,
                COUNT(*) FILTER (WHERE ${name === "versions" ? KEPT_VERSION : "false"}) AS kept
         FROM json_each(?1) AS record`,
        JSON.stringify(page.records),
      );
      unreadable.push(...page.unreadable);
      unknown += row?.unknown ?? 0;
      kept += row?.kept ?? 0;
      cursor = page.cursor;
    } while (cursor);
  }
  // Those that are damaged are among the unknown ones already, unless their item was deleted.
  unknown += unreadable.length;
  return { unknown, kept, unmarked, unreadable: [...unreadable, ...damaged] };
});
export const countUnknownRecords = () => Effect.map(compareRecords(), ({ unknown }) => unknown);

/** True for rows whose record belongs between the ends of a listed page, but is not in it. */
const isMissing = (key: string) => `
  ${key} > ?1 AND (?2 IS NULL OR ${key} <= ?2) AND ${key} NOT IN (SELECT value FROM json_each(?3))`;

const MARK_PENDING = {
  revocations: `UPDATE api_tokens SET revocation_journaled_at = NULL
    WHERE revocation_journaled_at IS NOT NULL
      AND ${isMissing(`'${JOURNAL.revocations}' || id || '.json'`)}`,
  deletions: `UPDATE items SET tombstoned_at = NULL
    WHERE tombstoned_at IS NOT NULL AND ${isMissing(`'${JOURNAL.deletions}' || id || '.json'`)}`,
  // Only the newest sharing record counts when a rebuild ends.
  sharing: `UPDATE items SET sharing_journaled = 0
    WHERE sharing_journaled > 0 AND deleted_at IS NULL AND ${isMissing(
      `'${JOURNAL.sharing}' || id || '/' || printf('%08d', sharing_journaled) || '.json'`,
    )}`,
  versions: `UPDATE versions SET journaled_at = NULL
    WHERE journaled_at IS NOT NULL
      AND item_id IN (SELECT id FROM items WHERE deleted_at IS NULL) AND ${isMissing(
        `'${JOURNAL.versions}' || item_id || '/' || printf('%08d', version) || '.json'`,
      )}`,
};

/**
 * Finds records that D1 counts on but R2 has lost, so that the hourly job writes them again. A
 * record written after its page was listed is marked too, which only makes the job confirm it.
 */
export const markLostRecords = Effect.fn("markLostRecords")(function* (cleanup: string) {
  let lost = 0;
  for (const name of LISTED_NAMES) {
    let after: string | null = "";
    while (after !== null) {
      const startAfter: string = after;
      const page: R2Objects = yield* inBucket((bucket) =>
        bucket.list({ prefix: JOURNAL[name], ...(startAfter && { startAfter }) }),
      );
      const keys = page.objects.map(({ key }) => key);
      const last: string | null = page.truncated ? (keys.at(-1) ?? null) : null;
      lost += yield* run(
        `${MARK_PENDING[name]} AND ${isLatestCleanup("?4")}`,
        startAfter,
        last,
        JSON.stringify(keys),
        cleanup,
      );
      after = last;
    }
  }
  return lost;
});

/** Lists what records are about, as ID, number and mark, without opening them. */
const listRecords = Effect.fn("listRecords")(function* (
  name: keyof typeof JOURNAL,
  cursor: string | undefined,
  within = "",
) {
  const page = yield* inBucket((bucket) =>
    bucket.list({ prefix: `${JOURNAL[name]}${within}`, cursor, include: ["customMetadata"] }),
  );
  const records: ListedRecord[] = [];
  const unreadable: string[] = [];
  for (const { key, customMetadata } of page.objects) {
    const [, id, text] = LISTED[name].key.exec(key) ?? [];
    const number = text === "" ? 0 : numberOf(text);
    const isId = id !== undefined && (name === "revocations" || isItemId(id));
    if (!isId || number === null) unreadable.push(key);
    else records.push([id, number, customMetadata?.mark ?? null]);
  }
  const listing: Listing = {
    records,
    unreadable,
    cursor: page.truncated ? page.cursor : undefined,
  };
  return listing;
});

/** Drops an item's version and sharing records. Its deletion record stays forever. */
export const removeItemJournal = Effect.fn("removeItemJournal")(function* (
  itemId: string,
  cleanup: string,
) {
  for (const prefix of [JOURNAL.versions, JOURNAL.sharing]) {
    let page: R2Objects;
    do {
      page = yield* inBucket((bucket) => bucket.list({ prefix: `${prefix}${itemId}/` }));
      const keys = page.objects.map((object) => object.key);
      if (keys.length > 0) {
        yield* confirmCleanup(cleanup);
        yield* inBucket((bucket) => bucket.delete(keys));
      }
    } while (page.truncated);
  }
});
