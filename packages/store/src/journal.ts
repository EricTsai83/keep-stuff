import {
  type DeletionRecord,
  DurableRecord,
  fingerprint,
  Internal,
  isItemId,
  RECORD_SCHEMA_VERSION,
  type SharingRecord,
  type TagsRecord,
  Unavailable,
  VersionConflict,
  type VersionRecord,
} from "@keepstuff/core";
import * as Cause from "effect/Cause";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { fromStorage, inBucket } from "./bucket.ts";
import { Flag, IdRow, JsonTexts, TextOrNull, VisibilityColumn } from "./columns.ts";
import {
  all,
  batch,
  decodeAll,
  decodeFirst,
  first,
  join,
  listOf,
  quoted,
  run,
  type Sql,
  sql,
} from "./database.ts";
import { BLOBS, FileRow, toStoredFile } from "./files.ts";
import { now, OWNER, StoreFault } from "./state.ts";
import { confirmCleanup, isLatestCleanup } from "./system-state.ts";
import { CurrentTerms } from "./terms.ts";

/**
 * The journal keeps a second copy of what must survive losing or rewinding D1: every version,
 * the tags as they were last changed, the sharing history, deletions and revoked tokens. Writing it
 * never decides whether an operation succeeded. Records that could not be written stay marked in D1
 * until the hourly job catches up.
 */
export const JOURNAL = {
  versions: "journal/versions/",
  tags: "journal/tags/",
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
    case "tags":
      return keyOfTags(record.itemId);
  }
}

const keyOfTags = (itemId: string) => `${JOURNAL.tags}${itemId}.json`;

/**
 * What tells a record from another one with the same number, stored so that listing shows it.
 */
const markOf = (record: DurableRecord) => {
  if (record.type === "version") return record.fingerprint;
  if (record.type === "tags") return `${record.version}:${record.fingerprint}:${record.changedAt}`;
  if (record.type !== "sharing") return null;
  const { visibility, publicId } = record;
  return visibility === "private" ? visibility : `${visibility}:${publicId}`;
};
/** The same for the decision that D1 has. */
const MARK_OF_SHARING = sql`CASE visibility WHEN 'private' THEN visibility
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

const writeVersionRecord = Effect.fn("writeVersionRecord")(function* (record: VersionRecord) {
  const existing = yield* findVersionRecord(record);
  const unchanged = existing ? { etagMatches: existing.etag } : IF_ABSENT;
  if (!(yield* putRecord(record, unchanged))) {
    const message = `${journalKey(record)} changed while it was being written`;
    return yield* new StoreFault({ message });
  }
});

export const VersionRow = Schema.Struct({
  title: Schema.String,
  summary: Schema.String,
  tags: JsonTexts,
  fingerprint: Schema.String,
  published_at: Schema.String,
  published_by: Schema.String,
  is_restored: Flag,
});
/**
 * Its revision alone does not identify a decision. Once one is dropped because the journal is ahead
 * of D1, the next one can have the same number.
 */
export const SharingDecision = Schema.Struct({
  public_id: TextOrNull,
  visibility: VisibilityColumn,
  sharing_revision: Schema.Int,
});
export type SharingDecision = typeof SharingDecision.Type;
export const SharingRow = Schema.Struct({ id: Schema.String, ...SharingDecision.fields });
export type SharingRow = typeof SharingRow.Type;
export const TagsRow = Schema.Struct({
  id: Schema.String,
  version: Schema.Int,
  fingerprint: Schema.String,
  tags: JsonTexts,
  changed_at: Schema.String,
  journaled_at: TextOrNull,
});
type TagsRow = typeof TagsRow.Type;
export const DeletionRow = Schema.Struct({
  id: Schema.String,
  latest_version: Schema.Int,
  deleted_at: Schema.String,
  deleted_by: Schema.String,
});
type DeletionRow = typeof DeletionRow.Type;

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
  tags: (row: TagsRow): TagsRecord => ({
    schemaVersion: RECORD_SCHEMA_VERSION,
    type: "tags",
    itemId: row.id,
    version: row.version,
    fingerprint: row.fingerprint,
    tags: row.tags,
    changedAt: row.changed_at,
  }),
};

export const StoredFileRow = Schema.Struct({ ...FileRow.fields, r2_key: Schema.String });

export const journalVersion = Effect.fn("journalVersion")(function* (
  itemId: string,
  version: number,
) {
  // Read at once. If D1 goes back in time and uses the number again, the files are of another one.
  const [versions, versionFiles] = yield* batch([
    sql`SELECT title, summary, tags, fingerprint, published_at, published_by, is_restored
       FROM versions WHERE item_id = ${itemId} AND version = ${version}`,
    sql`SELECT f.kind, f.path, f.sha256, b.size, f.media_type, b.r2_key
       FROM version_files f JOIN blobs b ON b.sha256 = f.sha256
       WHERE f.item_id = ${itemId} AND f.version = ${version} ORDER BY f.kind, f.path`,
  ]);
  const row = yield* decodeFirst(VersionRow, versions);
  if (!row) return;
  const files = yield* decodeAll(StoredFileRow, versionFiles);

  yield* writeVersionRecord({
    schemaVersion: RECORD_SCHEMA_VERSION,
    type: "version",
    itemId,
    version,
    title: row.title,
    summary: row.summary,
    tags: row.tags,
    fingerprint: row.fingerprint,
    publishedAt: row.published_at,
    publishedBy: row.published_by,
    isRestored: row.is_restored,
    files: files.map((file) => ({
      ...toStoredFile(file),
      r2Key: file.r2_key,
    })),
  });
  // D1 may have gone back in time meanwhile, and have another version with this number by now.
  yield* run(
    sql`UPDATE versions SET journaled_at = ${yield* now}
     WHERE item_id = ${itemId} AND version = ${version} AND fingerprint = ${row.fingerprint}`,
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
  const isMeant = only
    ? sql`sharing_revision = ${only.sharing_revision} AND visibility = ${only.visibility}
            AND public_id IS ${only.public_id}`
    : sql`true`;
  const row = yield* first(
    SharingRow,
    sql`SELECT id, public_id, visibility, sharing_revision FROM items
     WHERE id = ${itemId} AND sharing_revision > sharing_journaled AND ${isMeant}`,
  );
  if (!row) return null;
  const last = yield* findLastSharing(itemId);
  const isAhead = last !== null && !(yield* isWritten(last, row));
  const isWithdrawal = row.visibility === "private";
  let revision = row.sharing_revision;
  if (isAhead) revision = isWithdrawal ? last.revision + 1 : Math.min(revision, last.revision - 1);

  /** Changes nothing once D1 holds another decision, whether that is a later or an earlier one. */
  const update = (change: Sql, current: number) =>
    run(
      sql`UPDATE items SET ${change}
       WHERE id = ${itemId} AND sharing_revision = ${current}
         AND visibility = ${row.visibility} AND public_id IS ${row.public_id}`,
    );
  if (revision !== row.sharing_revision) {
    const changes = yield* update(sql`sharing_revision = ${revision}`, row.sharing_revision);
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
  yield* update(sql`sharing_journaled = MAX(sharing_journaled, ${revision})`, revision);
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
  const row = yield* first(
    SharingRow,
    sql`SELECT id, public_id, visibility, sharing_revision FROM items WHERE id = ${itemId}`,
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
  const row = yield* first(
    DeletionRow,
    sql`SELECT id, latest_version, deleted_at, deleted_by FROM items
     WHERE id = ${itemId} AND deleted_at IS NOT NULL`,
  );
  if (!row) return;
  yield* putRecord(recordOf.deletion(row));
  yield* run(sql`UPDATE items SET tombstoned_at = ${yield* now} WHERE id = ${itemId}`);
});

/** Finds the tags of an item, if they were changed since its latest version. */
export const changedTags = (itemId: string) => sql`
  SELECT i.id, v.version, v.fingerprint, v.journaled_at, i.tags, i.tags_changed_at AS changed_at
  FROM items i JOIN versions v ON v.item_id = i.id AND v.version = i.latest_version
  WHERE i.id = ${itemId} AND i.tags_version = i.latest_version AND i.deleted_at IS NULL`;

/** Only a version like this can be brought back. */
export const isIntact = Effect.fnUntraced(function* (record: VersionRecord) {
  const areStored = record.files.every(({ sha256, r2Key }) =>
    r2Key?.startsWith(`${BLOBS}${sha256}/`),
  );
  return areStored && (yield* fingerprint(record)) === record.fingerprint;
});

/** D1 may count on a version that R2 has lost since. */
const hasVersionOf = Effect.fn("hasVersionOf")(function* (tags: TagsRecord) {
  const key = keyOfListed("versions", tags.itemId, tags.version);
  const object = yield* inBucket((bucket) => bucket.get(key));
  const stored = object && (yield* parseRecord(object));
  return (
    stored?.type === "version" &&
    journalKey(stored) === key &&
    stored.fingerprint === tags.fingerprint &&
    (yield* isIntact(stored))
  );
});

/**
 * The record is null if there is none that makes sense. Without its version it would never apply,
 * and must not stand in the way of others.
 */
export const findTagsRecord = Effect.fn("findTagsRecord")(function* (itemId: string) {
  const key = keyOfTags(itemId);
  const existing = yield* inBucket((bucket) => bucket.get(key));
  const record = existing && (yield* parseRecord(existing));
  const isUseful =
    record?.type === "tags" && journalKey(record) === key && (yield* hasVersionOf(record));
  return { existing, stored: isUseful ? record : null };
});

/** One of the same version that has other content is about another history, and does not count. */
export const isLaterChange = (a: TagsRecord, b: TagsRecord) =>
  a.version === b.version
    ? a.fingerprint === b.fingerprint && a.changedAt > b.changedAt
    : a.version > b.version;

/**
 * Writes the current tags, in place of the ones before. Not before the version that they belong to,
 * because without it they would mean nothing, and the ones before would be lost. If the journal has
 * later ones, D1 went back in time. Those stay, and a rebuild brings them back.
 */
export const journalTags = Effect.fn("journalTags")(function* (itemId: string) {
  const row = yield* first(
    TagsRow,
    sql`${changedTags(itemId)} AND i.tags_changed_at IS NOT i.tags_journaled_at`,
  );
  if (!row) return;
  const record = recordOf.tags(row);
  if (!row.journaled_at || !(yield* hasVersionOf(record))) {
    return yield* new StoreFault({ message: "The journal has to have the version first" });
  }
  const key = journalKey(record);
  const { existing, stored } = yield* findTagsRecord(itemId);
  if (stored && isLaterChange(stored, record)) {
    return yield* new StoreFault({ message: `${key} is later than the tags in the database` });
  }
  const unchanged = existing ? { etagMatches: existing.etag } : IF_ABSENT;
  if (!(yield* putRecord(record, unchanged))) {
    return yield* new StoreFault({ message: `${key} changed while it was being written` });
  }
  // Does not count for a change that came meanwhile.
  yield* run(
    sql`UPDATE items SET tags_journaled_at = ${row.changed_at}
     WHERE id = ${itemId} AND tags_changed_at = ${row.changed_at}`,
  );
});

const revocationKey = (tokenId: string) => `${JOURNAL.revocations}${tokenId}.json`;

/**
 * Restoring D1 to an earlier time would let a revoked token in again. R2 remembers it. The name of
 * the record is all that counts, so it also works if the rest is damaged.
 */
export const journalRevocation = Effect.fn("journalRevocation")(function* (tokenId: string) {
  yield* put(revocationKey(tokenId), { schemaVersion: RECORD_SCHEMA_VERSION, tokenId });
  yield* run(
    sql`UPDATE api_tokens SET revocation_journaled_at = ${yield* now} WHERE id = ${tokenId}`,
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
  const time = yield* now;
  yield* run(
    sql`UPDATE api_tokens SET revoked_at = COALESCE(revoked_at, ${time}),
                           revocation_journaled_at = ${time}
     WHERE id IN ${listOf(page.records.map(([id]) => id))}
       AND (revoked_at IS NULL OR revocation_journaled_at IS NULL)`,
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
) =>
  Effect.flatMap(CurrentTerms, ({ guest }) =>
    // Guests have no journal, so nothing is missing from it.
    guest === null
      ? Effect.map(attemptJournal(record, itemId, write), Option.isSome)
      : Effect.succeed(true),
  );

/** Only of the owner. What guests have never gets into the journal. */
const PENDING = {
  versions: sql`SELECT v.item_id AS id, v.version FROM versions v JOIN items i ON i.id = v.item_id
             WHERE v.journaled_at IS NULL AND i.deleted_at IS NULL
               AND i.workspace_id = ${OWNER}`,
  sharing: sql`SELECT id FROM items
            WHERE sharing_revision > sharing_journaled AND deleted_at IS NULL
              AND workspace_id = ${OWNER}`,
  deletions: sql`SELECT id FROM items
              WHERE deleted_at IS NOT NULL AND tombstoned_at IS NULL
                AND workspace_id = ${OWNER}`,
  // What a newer version has replaced matters no more.
  tags: sql`SELECT id FROM items
         WHERE tags_changed_at IS NOT tags_journaled_at AND deleted_at IS NULL
           AND tags_version = latest_version AND workspace_id = ${OWNER}`,
  revocations: sql`SELECT id FROM api_tokens
                WHERE revoked_at IS NOT NULL AND revocation_journaled_at IS NULL
                  AND workspace_id = ${OWNER}`,
};

const VersionNumber = Schema.Struct({ id: Schema.String, version: Schema.Int });

/** Writes the records that an earlier operation could not. Withdrawals go first. */
export const retryPendingJournal = Effect.fn("retryPendingJournal")(function* () {
  const pending = (query: Sql) => all(IdRow, sql`${query} LIMIT ${RETRY_BATCH}`);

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
  for (const { id, version } of yield* all(
    VersionNumber,
    sql`${PENDING.versions} LIMIT ${RETRY_BATCH}`,
  )) {
    if (!(yield* tryJournal("version", id, journalVersion(id, version)))) failed++;
  }
  for (const { id } of yield* pending(PENDING.tags)) {
    if (!(yield* tryJournal("tags", id, journalTags(id)))) failed++;
  }
  return { failed };
});

const countOf = (...queries: Sql[]) =>
  join(
    queries.map((query) => sql`(SELECT COUNT(*) FROM (${query}))`),
    " + ",
  );
const TotalRow = Schema.Struct({ total: Schema.Int });

export const countPendingJournal = Effect.fn("countPendingJournal")(function* () {
  const row = yield* first(TotalRow, sql`SELECT ${countOf(...Object.values(PENDING))} AS total`);
  return row?.total ?? 0;
});

/** SQL that counts what must be in the journal before older records may count. */
export const PENDING_WITHDRAWALS = countOf(PENDING.revocations, PENDING.deletions, PENDING.sharing);

export const confirmWithdrawals = Effect.fn("confirmWithdrawals")(function* () {
  const row = yield* first(TotalRow, sql`SELECT ${PENDING_WITHDRAWALS} AS total`);
  if (!row?.total) return;
  return yield* new Unavailable({
    message: "Some withdrawals are not in the journal yet. Try again",
  });
});

/**
 * Finds the item of a record, unless it was deleted, which settles every other record. A guest may
 * have taken the ID of an item that D1 has lost, and that settles nothing.
 */
const unlessItem = (condition: Sql) => sql`
  NOT EXISTS (SELECT 1 FROM items i WHERE i.id = record.value ->> 0 AND i.workspace_id = ${OWNER}
                AND (i.deleted_at IS NOT NULL OR (${condition})))`;

/** Matches no decision and no version. */
const UNREADABLE = "unreadable";
/** What the mark of the tags of version `v` begins with. The time follows. */
const TAGS_OF_VERSION = sql`(v.version || ':' || v.fingerprint || ':')`;

const LISTED = {
  revocations: {
    key: /^journal\/revocations\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})()\.json$/,
    unknown: sql`EXISTS (SELECT 1 FROM api_tokens t
                      WHERE t.id = record.value ->> 0 AND t.revoked_at IS NULL)`,
  },
  deletions: {
    key: /^journal\/deletions\/([a-z0-9-]+)()\.json$/,
    // A guest who has the ID now is not in the way: the page stays deleted. Once they are gone, D1
    // is behind until a rebuild.
    unknown: sql`${unlessItem(sql`false`)}
      AND NOT EXISTS (SELECT 1 FROM items i
                      WHERE i.id = record.value ->> 0 AND i.workspace_id <> ${OWNER})`,
  },
  sharing: {
    key: /^journal\/sharing\/([a-z0-9-]+)\/(\d+)\.json$/,
    // Nothing can be shared of an item without versions. If D1 has lost those, their own records
    // say so. If the journal has lost them too, no rebuild can ever apply this one. Without a mark,
    // the same number says nothing yet.
    unknown: sql`EXISTS (SELECT 1 FROM items i
                      WHERE i.id = record.value ->> 0 AND i.workspace_id = ${OWNER}
                        AND i.deleted_at IS NULL
                        AND i.latest_version > 0
                        AND (i.sharing_revision < record.value ->> 1
                             OR (i.sharing_revision = record.value ->> 1
                                 AND record.value ->> 2 IS NOT NULL
                                 AND ${MARK_OF_SHARING} IS NOT record.value ->> 2)))`,
  },
  tags: {
    key: /^journal\/tags\/([a-z0-9-]+)()\.json$/,
    // Those of an earlier version are over. If D1 has lost the version, that one's own record says
    // so, unless the owner chose another one.
    unknown: sql`EXISTS (SELECT 1 FROM items i
                      JOIN versions v ON v.item_id = i.id AND v.version = i.latest_version
                      WHERE i.id = record.value ->> 0 AND i.workspace_id = ${OWNER}
                        AND i.deleted_at IS NULL
                        AND (record.value ->> 2 = ${quoted(UNREADABLE)}
                             OR (instr(record.value ->> 2, ${TAGS_OF_VERSION}) = 1
                                 AND (i.tags_version IS NOT v.version OR i.tags_changed_at
                                       < substr(record.value ->> 2, length(${TAGS_OF_VERSION}) + 1)))))`,
  },
  versions: {
    // Longer numbers would be sorted, and replayed, before the ones that they follow.
    key: /^journal\/versions\/([a-z0-9-]+)\/(\d{8})\.json$/,
    // A record D1 has not confirmed may describe another version with the same number.
    unknown: unlessItem(sql`EXISTS (
      SELECT 1 FROM versions v WHERE v.item_id = i.id
        AND v.version = record.value ->> 1 AND v.journaled_at IS NOT NULL
        AND v.fingerprint = COALESCE(record.value ->> 2, v.fingerprint))`),
  },
};
/** Versions that the journal has of a deleted item, and D1 has not. They are kept until its purge. */
const KEPT_VERSION = sql`EXISTS (
  SELECT 1 FROM items i
  WHERE i.id = record.value ->> 0 AND i.workspace_id = ${OWNER}
    AND i.deleted_at IS NOT NULL AND i.purged_at IS NULL
    AND NOT EXISTS (
      SELECT 1 FROM versions v WHERE v.item_id = i.id AND v.version = record.value ->> 1
        AND (v.fingerprint = record.value ->> 2
             OR (record.value ->> 2 IS NULL AND v.journaled_at IS NOT NULL))))`;
const LISTED_NAMES = ["revocations", "deletions", "sharing", "tags", "versions"] as const;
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

/** The records that a listing cannot tell apart without a mark, and what to call them in the log. */
const MARKED = { versions: "version", sharing: "sharing", tags: "tags" } as const;
type Marked = keyof typeof MARKED;
const isMarked = (name: keyof typeof JOURNAL): name is Marked => name in MARKED;

const keyOfListed = (name: Marked, id: string, number: number) =>
  name === "tags" ? keyOfTags(id) : `${JOURNAL[name]}${id}/${sequence(number)}.json`;

/** A manual repair may lose object metadata. Compare the actual record without rewriting it. */
const readMark = Effect.fn("readMark")(function* (name: Marked, listed: ListedRecord) {
  const [id, number] = listed;
  const key = keyOfListed(name, id, number);
  const object = yield* inBucket((bucket) => bucket.get(key));
  const record = object && (yield* parseRecord(object));
  listed[2] = (record && journalKey(record) === key && markOf(record)) || UNREADABLE;
});

const ComparedRow = Schema.Struct({ unknown: Schema.Int, kept: Schema.Int });

/**
 * Counts journal records that D1 does not know. Any at all means D1 was lost or rewound and not
 * rebuilt yet. Files that look unused may then belong to versions D1 has forgotten. Keys that are
 * no name of a record count as well, because nobody knows what they are about. Those that still lack
 * a mark cannot be compared yet.
 */
export const compareRecords = Effect.fn("compareRecords")(function* () {
  const unreadable = yield* listUnknownFolders;
  const damaged: string[] = [];
  let [unknown, kept, unmarked] = [0, 0, 0];
  for (const name of LISTED_NAMES) {
    let cursor: string | undefined;
    do {
      const page = yield* listRecords(name, cursor);
      if (isMarked(name)) {
        const bare = page.records.filter(([, , mark]) => mark === null);
        yield* Effect.forEach(
          bare,
          (record) => tryJournal(MARKED[name], record[0], readMark(name, record)),
          { concurrency: 10, discard: true },
        );
        const odd = bare.filter(([, , mark]) => mark === UNREADABLE);
        damaged.push(...odd.map(([id, number]) => keyOfListed(name, id, number)));
        unmarked += bare.filter(([, , mark]) => mark === null).length;
      }
      // D1 is asked after R2 was listed, so an operation finishing in between is known to both.
      const row = yield* first(
        ComparedRow,
        sql`SELECT COUNT(*) FILTER (WHERE ${LISTED[name].unknown}) AS unknown,
                COUNT(*) FILTER (WHERE ${name === "versions" ? KEPT_VERSION : sql`false`}) AS kept
         FROM json_each(${JSON.stringify(page.records)}) AS record`,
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

/** The ends of a page that was listed, and the keys in it. Null if nothing comes after it. */
type ListedPage = { after: string; last: string | null; keys: string };

/** True for rows whose record belongs between the ends of a listed page, but is not in it. */
const isMissing = (key: Sql, { after, last, keys }: ListedPage) => sql`
  ${key} > ${after} AND (${last} IS NULL OR ${key} <= ${last})
    AND ${key} NOT IN (SELECT value FROM json_each(${keys}))`;

/** SQL for the key of a record, by what its row has. */
const KEY = {
  revocations: sql`${quoted(JOURNAL.revocations)} || id || '.json'`,
  deletions: sql`${quoted(JOURNAL.deletions)} || id || '.json'`,
  sharing: sql`${quoted(JOURNAL.sharing)} || id || '/' || printf('%08d', sharing_journaled) || '.json'`,
  tags: sql`${quoted(JOURNAL.tags)} || id || '.json'`,
  versions: sql`${quoted(JOURNAL.versions)} || item_id || '/' || printf('%08d', version) || '.json'`,
};

const MARK_PENDING = {
  revocations: sql`UPDATE api_tokens SET revocation_journaled_at = NULL
    WHERE revocation_journaled_at IS NOT NULL`,
  deletions: sql`UPDATE items SET tombstoned_at = NULL WHERE tombstoned_at IS NOT NULL`,
  // Only the newest sharing record counts when a rebuild ends.
  sharing: sql`UPDATE items SET sharing_journaled = 0
    WHERE sharing_journaled > 0 AND deleted_at IS NULL`,
  tags: sql`UPDATE items SET tags_journaled_at = NULL
    WHERE tags_journaled_at IS NOT NULL AND tags_version = latest_version AND deleted_at IS NULL`,
  versions: sql`UPDATE versions SET journaled_at = NULL
    WHERE journaled_at IS NOT NULL
      AND item_id IN (SELECT id FROM items WHERE deleted_at IS NULL)`,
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
      const listed = { after: startAfter, last, keys: JSON.stringify(keys) };
      lost += yield* run(
        sql`${MARK_PENDING[name]} AND ${isMissing(KEY[name], listed)}
          AND ${isLatestCleanup(cleanup)}`,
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
) {
  const page = yield* inBucket((bucket) =>
    bucket.list({ prefix: JOURNAL[name], cursor, include: ["customMetadata"] }),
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

/** Drops an item's version, tags and sharing records. Its deletion record stays forever. */
export const removeItemJournal = Effect.fn("removeItemJournal")(function* (
  itemId: string,
  cleanup: string,
) {
  const prefixes = [
    `${JOURNAL.versions}${itemId}/`,
    keyOfTags(itemId),
    `${JOURNAL.sharing}${itemId}/`,
  ];
  for (const prefix of prefixes) {
    let page: R2Objects;
    do {
      page = yield* inBucket((bucket) => bucket.list({ prefix }));
      const keys = page.objects.map((object) => object.key);
      if (keys.length > 0) {
        yield* confirmCleanup(cleanup);
        yield* inBucket((bucket) => bucket.delete(keys));
      }
    } while (page.truncated);
  }
});
