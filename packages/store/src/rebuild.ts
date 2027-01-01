import {
  type BackupRecord,
  type DeletionRecord,
  fingerprint,
  InvalidInput,
  REBUILD_PHASES,
  RECORD_SCHEMA_VERSION,
  type RebuildPhase,
  type RebuildStep,
  type SharingRecord,
  type TagsRecord,
  Unavailable,
  VersionConflict,
  VersionContent,
  type VersionRecord,
} from "@keepstuff/core";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { compareBlobs, DAMAGED_ITEMS } from "./blobs.ts";
import { inBucket } from "./bucket.ts";
import { Sha256Row, TextOrNull } from "./columns.ts";
import { all, batch, decodeFirst, exists, listOf, run, type Sql, sql } from "./database.ts";
import { assertFilesReady, isOwners, mediaTypeOf } from "./files.ts";
import {
  applyRevocations,
  confirmWithdrawals,
  findLastSharing,
  findTagsRecord,
  findVersionRecord,
  isIntact,
  isLaterChange,
  isRecordName,
  JOURNAL,
  journalDeletion,
  journalForgotten,
  journalKey,
  journalTags,
  journalVersion,
  listSharing,
  listUnknownFolders,
  parseRecord,
  retryPendingJournal,
  tryJournal,
  unreadableRecord,
} from "./journal.ts";
import { finishRebuild, startRebuild } from "./maintenance.ts";
import { setSharing } from "./sharing.ts";
import { type Actor, findItemState, now, OWNER, requireOwnId } from "./state.ts";
import { confirmRebuild, rebuildBatch } from "./system-state.ts";
import { eraseAllTrials } from "./trials.ts";

/**
 * Rebuilding replays journal records into D1 after it was lost or rewound. Every step can run
 * again safely, and withdrawals are replayed first so nothing withdrawn comes back.
 *
 * Records come from the journal or from a backup. Those of the journal are durable already. Those
 * of a backup stay marked as pending in D1 until this installation's own journal has them.
 *
 * All of this is about the owner. A guest may have taken an ID that D1 had lost, and nothing here
 * changes what they have.
 */
type Origin = "backup" | { readonly rebuild: string };

const replay = (origin: Origin, statements: readonly Sql[]) =>
  origin === "backup" ? batch(statements) : rebuildBatch(origin.rebuild, statements);

/** Records of full versions are large, so a step reads only a few into memory at once. */
const RECORDS_PER_STEP = 20;

export const rebuildStep = Effect.fn("rebuildStep")(function* (
  actor: Actor,
  cursor: string | null,
) {
  const { phase, rebuild, position } =
    cursor !== null
      ? yield* parseCursor(cursor)
      : { phase: REBUILD_PHASES[0], rebuild: yield* prepareRebuild, position: undefined };
  yield* confirmRebuild(rebuild);
  const step: StepResult = yield* runPhase(actor, rebuild, phase, position);

  const nextPhase = REBUILD_PHASES[REBUILD_PHASES.indexOf(phase) + 1];
  const nextCursor = step.nextPosition
    ? `${phase}:${rebuild}:${step.nextPosition}`
    : nextPhase
      ? `${nextPhase}:${rebuild}:`
      : null;
  if (nextCursor === null) {
    yield* settleWithdrawals; // The owner may have made more of them meanwhile.
    yield* finishRebuild(rebuild);
  }
  const { processed, missingFiles, conflicts } = step;
  const result: RebuildStep = { phase, processed, missingFiles, conflicts, nextCursor };
  return result;
});

/** Older records must not win over a withdrawal only because the journal does not know it yet. */
const settleWithdrawals = Effect.andThen(retryPendingJournal(), confirmWithdrawals());
const prepareRebuild = Effect.gen(function* () {
  // First, so that an earlier rebuild does not count any more if this one cannot go on.
  const rebuild = yield* startRebuild;
  const [folder] = yield* listUnknownFolders;
  if (folder) return yield* unreadableRecord(folder);
  yield* settleWithdrawals;
  // They last a day, and must not be in the way of what the owner had.
  yield* eraseAllTrials();
  return rebuild;
});

/** Names the phase, the rebuild, and where in the phase to go on. */
const CURSOR = /^([a-z]+):([0-9a-f-]{36}):(.*)$/s;

const parseCursor = Effect.fnUntraced(function* (cursor: string) {
  const [, name, rebuild, position] = CURSOR.exec(cursor) ?? [];
  const phase = REBUILD_PHASES.find((known) => known === name);
  if (!phase || !rebuild) {
    return yield* new InvalidInput({ message: "The rebuild cursor is not valid" });
  }
  return { phase, rebuild, position: position || undefined };
});

type StepResult = Omit<RebuildStep, "phase" | "nextCursor"> & { nextPosition: string | undefined };
const NOTHING_FOUND = { missingFiles: [], conflicts: [] };

const runPhase = Effect.fn("runPhase")(function* (
  actor: Actor,
  rebuild: string,
  phase: RebuildPhase,
  position: string | undefined,
) {
  switch (phase) {
    case "revocations": {
      const { processed, unreadable, cursor } = yield* applyRevocations(position);
      if (unreadable[0]) return yield* unreadableRecord(unreadable[0]);
      return { ...NOTHING_FOUND, processed, nextPosition: cursor };
    }
    case "sharing":
      return yield* replaySharingPage(actor, rebuild, position);
    case "files":
      return yield* checkFiles(rebuild, position ?? "");
    default:
      return yield* replayJournalPage(actor, rebuild, JOURNAL[phase], position);
  }
});

const replayJournalPage = Effect.fn("replayJournalPage")(function* (
  actor: Actor,
  rebuild: string,
  prefix: string,
  cursor: string | undefined,
) {
  const page = yield* inBucket((bucket) =>
    bucket.list({ prefix, cursor, limit: RECORDS_PER_STEP }),
  );
  const records = yield* Effect.forEach(page.objects, ({ key }) => readRecord(key), {
    concurrency: "unbounded",
  });
  const conflicts: string[] = [];
  for (const record of records) {
    if (record.type === "deletion") yield* replayDeletion(actor, record, { rebuild });
    else if (record.type === "version") {
      const { hasConflict } = yield* replayVersion(actor, record, { rebuild });
      if (hasConflict) conflicts.push(`${record.itemId} v${record.version}`);
    } else if (record.type === "tags") yield* replayTags(record, { rebuild });
  }
  return {
    ...NOTHING_FOUND,
    processed: page.objects.length,
    conflicts,
    nextPosition: page.truncated ? page.cursor : undefined,
  };
});

/** Applies the last decision about each item. The ones before it no longer matter. */
const replaySharingPage = Effect.fn("replaySharingPage")(function* (
  actor: Actor,
  rebuild: string,
  cursor: string | undefined,
) {
  const page = yield* inBucket((bucket) =>
    bucket.list({ prefix: JOURNAL.sharing, delimiter: "/", cursor, limit: RECORDS_PER_STEP }),
  );
  if (page.objects[0]) return yield* unreadableRecord(page.objects[0].key);
  yield* Effect.forEach(
    page.delimitedPrefixes,
    Effect.fnUntraced(function* (prefix) {
      const { last, unreadable } = yield* listSharing(prefix.split("/")[2] ?? "");
      if (unreadable[0]) return yield* unreadableRecord(unreadable[0]);
      if (!last) {
        return yield* new Unavailable({ message: `The records under ${prefix} were just removed` });
      }
      const record = yield* readRecord(last.key);
      if (record.type === "sharing") yield* replaySharing(actor, record, rebuild);
    }),
    { concurrency: "unbounded", discard: true },
  );
  return {
    ...NOTHING_FOUND,
    processed: page.delimitedPrefixes.length,
    nextPosition: page.truncated ? page.cursor : undefined,
  };
});

const readRecord = Effect.fn("readRecord")(function* (key: string) {
  const object = yield* inBucket((bucket) => bucket.get(key));
  if (!object) {
    return yield* new Unavailable({ message: `Journal record ${key} was just removed` });
  }
  const record = yield* parseRecord(object);
  const isReadable =
    record !== null &&
    journalKey(record) === key &&
    isRecordName(key) &&
    (record.type !== "version" || (yield* isIntact(record)));
  if (!isReadable) return yield* unreadableRecord(key);
  return record;
});

const checkFiles = Effect.fn("checkFiles")(function* (rebuild: string, after: string) {
  // Uploads never remove a copy again, so one that has just arrived can be used as well.
  const { lost, next, checked } = yield* compareBlobs(after, yield* now, (statements) =>
    rebuildBatch(rebuild, statements),
  );
  const rows = yield* all(
    Sha256Row,
    sql`SELECT DISTINCT sha256 FROM (${DAMAGED_ITEMS})
     WHERE sha256 IN ${listOf(lost.map((row) => row.sha256))}`,
  );
  return {
    ...NOTHING_FOUND,
    processed: checked,
    missingFiles: rows.map((row) => row.sha256),
    nextPosition: next ?? undefined,
  };
});

/**
 * Nothing gets there by itself, and there is room for those that come later. The versions of an item
 * are replayed in the order of their keys, which is only right up to eight digits.
 */
const HIGHEST_VERSION = 1e7;

/** A backup can supply content and deletions, never permission to share. */
export const importRecord = Effect.fn("importRecord")(function* (
  actor: Actor,
  record: BackupRecord,
) {
  const isTooHigh =
    (record.type === "deletion" ? record.latestVersion : record.version) > HIGHEST_VERSION;
  if (isTooHigh) {
    return yield* new InvalidInput({
      message: `The ${record.type} of "${record.itemId}" is damaged`,
    });
  }
  yield* requireOwnId(actor, record.itemId);
  switch (record.type) {
    case "deletion":
      yield* replayDeletion(actor, record, "backup");
      return yield* journalDeletion(record.itemId);
    case "version":
      return yield* importVersion(actor, record);
    case "tags":
      return yield* importTags(actor, record);
  }
});

/**
 * Maintenance only allows withdrawals. Confirm privacy in both stores before accepting content,
 * even if D1 was rewound or has no row yet. Retries and subsequent versions reuse a recorded
 * withdrawal instead of appending one per version.
 */
export const withdrawForImport = Effect.fn("withdrawForImport")(function* (
  actor: Actor,
  itemId: string,
) {
  const item = yield* findItemState(actor, itemId);
  if (
    !item ||
    (item.visibility === "private" &&
      item.public_id === null &&
      item.sharing_revision === item.sharing_journaled)
  ) {
    const last = yield* findLastSharing(itemId);
    if (!last && !item?.sharing_revision) return;
    if (last && (!item || last.revision === item.sharing_revision)) {
      const record = yield* readRecord(last.key);
      if (record.type === "sharing" && record.visibility === "private") return;
    }
    if (!item && last) {
      return yield* journalForgotten({
        schemaVersion: RECORD_SCHEMA_VERSION,
        type: "sharing",
        itemId,
        revision: last.revision + 1,
        visibility: "private",
        publicId: null,
      });
    }
  }

  const { journalPending } = yield* setSharing(actor, itemId, { visibility: "private" });
  // The item may have been shared again while that was being recorded.
  const isPrivate = yield* exists(
    sql`SELECT 1 FROM items WHERE id = ${itemId} AND visibility = 'private'`,
  );
  if (isPrivate && !journalPending) return;
  return yield* new Unavailable({ message: "The withdrawal could not be recorded. Try again" });
});

const importVersion = Effect.fn("importVersion")(function* (actor: Actor, record: VersionRecord) {
  const { itemId, version } = record;
  const checked = yield* checkImportedVersion(record);
  yield* withdrawForImport(actor, itemId);
  const journaled = yield* findVersionRecord(checked).pipe(
    // The journal has another version. What follows in the backup is about that one's rival. A
    // failed download says nothing.
    Effect.tapErrorTag("VERSION_CONFLICT", () => markConflict(itemId)),
  );
  const { hasConflict, isJournaled } = yield* replayVersion(actor, checked, "backup");
  if (hasConflict) {
    const message = `"${itemId}" already has another version ${version}`;
    return yield* new VersionConflict({ message });
  }
  // R2 may have lost what D1 counts on.
  if (!isJournaled || !journaled) yield* journalVersion(itemId, version);
});

/** What D1 has may be later, or belong to another version. Then it stays. */
const importTags = Effect.fn("importTags")(function* (actor: Actor, record: TagsRecord) {
  yield* withdrawForImport(actor, record.itemId);
  // If D1 was lost, the journal may know a later change than the backup, or even a later version. A
  // rebuild brings that one back with its tags.
  const { stored } = yield* findTagsRecord(record.itemId);
  if (stored && stored.version > record.version) return;
  yield* replayTags(stored && isLaterChange(stored, record) ? stored : record, "backup");
  // R2 may have lost what D1 counts on.
  if (!stored)
    yield* run(sql`UPDATE items SET tags_journaled_at = NULL WHERE id = ${record.itemId}`);
  // D1 may have kept others, whose version has a conflict. The rest of the backup still counts.
  yield* tryJournal("tags", record.itemId, journalTags(record.itemId));
});

const markConflict = (itemId: string) =>
  run(sql`UPDATE items SET has_conflict = 1 WHERE id = ${itemId} AND deleted_at IS NULL`);

const decodeContent = Schema.decodeUnknownOption(VersionContent);

/** Holds a version from outside to the rules of a normal publish. */
const checkImportedVersion = Effect.fn("checkImportedVersion")(function* (record: VersionRecord) {
  const content = Option.getOrNull(decodeContent(record));
  if (!content || (yield* fingerprint(content)) !== record.fingerprint) {
    const name = `"${record.itemId}" version ${record.version}`;
    return yield* new InvalidInput({ message: `The record of ${name} is damaged` });
  }
  yield* assertFilesReady(content.files);
  // Storage keys from another bucket mean nothing here. The files were uploaded again.
  const files = record.files.map(({ r2Key: _, ...file }) => ({
    ...file,
    mediaType: mediaTypeOf(file),
  }));
  // The parsed content is what the fingerprint belongs to, for example without outer spaces.
  const { title, summary, tags } = content;
  const checked: VersionRecord = { ...record, title, summary, tags, files };
  return checked;
});

/**
 * The files are kept for a while after a deletion, so that it can be undone by hand. For one from a
 * backup, that begins when it arrives. The item may have been there until now, and with the date of
 * the record the next cleanup could erase it.
 */
const replayDeletion = Effect.fn("replayDeletion")(function* (
  actor: Actor,
  record: DeletionRecord,
  origin: Origin,
) {
  const time = yield* now;
  const at = origin === "backup" ? time : record.deletedAt;
  yield* replay(origin, [
    sql`INSERT INTO items (id, workspace_id, latest_version, created_by, created_at, updated_at,
                          deleted_at, deleted_by, tombstoned_at)
       VALUES (${record.itemId}, ${actor.workspaceId}, ${record.latestVersion}, ${record.deletedBy},
               ${at}, ${at}, ${at}, ${record.deletedBy}, ${origin === "backup" ? null : time})
       ON CONFLICT (id) DO UPDATE SET
         latest_version = MAX(latest_version, excluded.latest_version),
         deleted_at = COALESCE(deleted_at, excluded.deleted_at),
         deleted_by = COALESCE(deleted_by, excluded.deleted_by),
         tombstoned_at = COALESCE(excluded.tombstoned_at, tombstoned_at)
         WHERE workspace_id = excluded.workspace_id`,
  ]);
});

/** What tells a version from all others, also from one that has its number. */
type Identity = Pick<VersionRecord, "itemId" | "version" | "fingerprint">;

/** True once D1 holds this very version. The fingerprint covers the list of files. */
const hasVersion = ({ itemId, version, fingerprint }: Identity) => sql`EXISTS (
  SELECT 1 FROM versions
  WHERE item_id = ${itemId} AND version = ${version} AND fingerprint = ${fingerprint}
    AND workspace_id = ${OWNER})`;

/** All that tells of an old version that came back, if the record is from before that was noted. */
const repeatsEarlier = ({ itemId, version, fingerprint }: Identity) => sql`EXISTS (
  SELECT 1 FROM versions earlier
  WHERE earlier.item_id = ${itemId} AND earlier.version < ${version}
    AND earlier.fingerprint = ${fingerprint})`;

/** What D1 has under the number of a version. All of it is null if there is nothing. */
const StoredVersion = Schema.Struct({
  deleted_at: TextOrNull,
  fingerprint: TextOrNull,
  journaled_at: TextOrNull,
});

/**
 * Adds a version unless its number is taken. The transaction itself decides that, so the files of
 * two versions cannot mix. An item with a conflict gets nothing more: later versions belong to the
 * same other history, and one of them would become the page that readers see.
 *
 * A rebuild also brings back the versions of a deleted item. Its files are kept for a while, and the
 * cleanup would take them for unused.
 */
const replayVersion = Effect.fn("replayVersion")(function* (
  actor: Actor,
  record: VersionRecord,
  origin: Origin,
) {
  const { itemId, version } = record;
  const files = JSON.stringify(record.files);
  const restoredAt = yield* now;
  const isJournaled = origin === "backup" ? 0 : 1;
  const isRestored = record.isRestored === undefined ? null : Number(record.isRestored);
  const results = yield* replay(origin, [
    sql`INSERT INTO items (id, workspace_id, created_by, created_at, updated_at)
       VALUES (${itemId}, ${actor.workspaceId}, ${record.publishedBy},
               ${record.publishedAt}, ${record.publishedAt})
       ON CONFLICT (id) DO NOTHING`,
    sql`INSERT INTO versions (item_id, version, workspace_id, title, summary, tags, fingerprint,
                             published_by, published_at, journaled_at, is_restored)
       SELECT ${itemId}, ${version}, ${actor.workspaceId}, ${record.title}, ${record.summary},
              ${JSON.stringify(record.tags)}, ${record.fingerprint}, ${record.publishedBy},
              ${record.publishedAt}, ${isJournaled ? restoredAt : null},
              COALESCE(${isRestored}, ${repeatsEarlier(record)})
       FROM items WHERE id = ${itemId} AND workspace_id = ${actor.workspaceId} AND has_conflict = 0
         AND (deleted_at IS NULL OR (${isJournaled} AND purged_at IS NULL))
       ON CONFLICT (item_id, version) DO NOTHING`,
    sql`UPDATE items SET has_conflict = 1
       WHERE id = ${itemId} AND workspace_id = ${OWNER} AND deleted_at IS NULL
         AND NOT ${hasVersion(record)}`,
    // The journal has another version than D1 counts on. Until the owner has settled that, D1
    // is behind, and nothing is cleaned up.
    sql`UPDATE versions SET journaled_at = NULL
       WHERE item_id = ${itemId} AND version = ${version} AND fingerprint <> ${record.fingerprint}
         AND ${isJournaled} AND workspace_id = ${OWNER}`,
    // A known file stays where D1 says, unless only guests had it. If it is not there, the last phase
    // looks for other copies.
    sql`INSERT INTO blobs (sha256, r2_key, size, created_at)
       SELECT value ->> 'sha256', value ->> 'r2Key', value ->> 'size', ${restoredAt}
       FROM json_each(${files})
       WHERE value ->> 'r2Key' IS NOT NULL AND ${hasVersion(record)} GROUP BY value ->> 'sha256'
       ON CONFLICT (sha256) DO UPDATE
         SET r2_key = excluded.r2_key, created_at = excluded.created_at, missing_since = NULL
         WHERE NOT ${isOwners("blobs.r2_key")}`,
    sql`INSERT INTO version_files (item_id, version, kind, path, sha256, media_type)
       SELECT ${itemId}, ${version}, value ->> 'kind', value ->> 'path', value ->> 'sha256',
              value ->> 'mediaType'
       FROM json_each(${files}) WHERE ${hasVersion(record)}
       ON CONFLICT (item_id, version, kind, path) DO NOTHING`,
    sql`UPDATE items SET latest_version = MAX(latest_version, ${version}),
                        updated_at = MAX(updated_at, ${record.publishedAt})
       WHERE id = ${itemId} AND ${hasVersion(record)}`,
    sql`SELECT i.deleted_at, v.fingerprint, v.journaled_at FROM items i
       LEFT JOIN versions v ON v.item_id = i.id AND v.version = ${version}
       WHERE i.id = ${itemId} AND i.workspace_id = ${OWNER}`,
  ]);
  const stored = yield* decodeFirst(StoredVersion, results.at(-1));
  if (stored?.deleted_at) return { hasConflict: false, isJournaled: true };
  return {
    hasConflict: stored?.fingerprint !== record.fingerprint,
    isJournaled: stored?.journaled_at != null,
  };
});

/** Applies the last change of the tags, unless D1 has a later one or another latest version. */
const replayTags = (record: TagsRecord, origin: Origin) =>
  replay(origin, [
    sql`UPDATE items SET tags = ${JSON.stringify(record.tags)}, tags_version = ${record.version},
                        tags_changed_at = ${record.changedAt},
                        tags_journaled_at = ${origin === "backup" ? null : record.changedAt}
       WHERE id = ${record.itemId} AND deleted_at IS NULL AND latest_version = ${record.version}
         AND (tags_version IS NOT ${record.version} OR tags_changed_at < ${record.changedAt})
         AND ${hasVersion(record)}`,
  ]);

/** The item was made private, and the journal does not know that yet. */
const IS_WITHDRAWING = sql`(visibility = 'private' AND sharing_revision > sharing_journaled)`;

/**
 * Applies a sharing record if D1 does not have a later one. After a conflict, the record was made
 * for other content, so it may only close the item, and its key does not open this one. If D1 has
 * another key than the record, a withdrawal may have come between the two, which still holds. Nor
 * does a record undo a withdrawal that is still pending.
 *
 * D1 may also count on a decision with the number of the record that is another one, if both D1 and
 * R2 were restored. Then nobody knows which is later, and the item is only shown to those who both
 * let in.
 *
 * In all these cases, the state that results is a new decision. It goes behind the record, and stays
 * pending until the journal has it.
 */
function replaySharing(actor: Actor, record: SharingRecord, rebuild: string) {
  const { itemId, visibility, revision } = record;
  // Older records of a withdrawal still hold the key, which must not come back with it.
  const key = visibility === "private" ? null : record.publicId;
  const isNew = sql`(has_conflict = 1 OR ${IS_WITHDRAWING} OR sharing_revision = ${revision})`;
  const narrows = sql`(${visibility} = 'link' AND visibility = 'public')`;
  const closes = sql`(${visibility} = 'private' OR public_id IS NOT ${key}
    OR (has_conflict = 1 AND ${narrows}))`;
  const orNew = (value: string | null, current: Sql, closed: Sql) =>
    sql`CASE WHEN NOT ${isNew} OR (NOT ${closes} AND ${narrows}) THEN ${value}
          WHEN ${closes} THEN ${closed} ELSE ${current} END`;
  return rebuildBatch(rebuild, [
    sql`UPDATE items SET
         visibility = ${orNew(visibility, sql`visibility`, sql`'private'`)},
         public_id = ${orNew(key, sql`public_id`, sql`NULL`)},
         sharing_revision = ${revision} + ${isNew},
         sharing_journaled = ${revision}
       WHERE id = ${itemId} AND workspace_id = ${actor.workspaceId} AND deleted_at IS NULL
         AND (sharing_revision < ${revision}
              OR (sharing_revision = ${revision} AND sharing_journaled = ${revision}
                  AND (visibility <> ${visibility}
                       OR (${visibility} <> 'private' AND public_id IS NOT ${key}))))
         AND (${visibility} = 'private' OR latest_version > 0)`,
  ]);
}
