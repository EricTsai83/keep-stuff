import {
  type DeletionRecord,
  type DurableRecord,
  fingerprint,
  InvalidInput,
  REBUILD_PHASES,
  RECORD_SCHEMA_VERSION,
  type RebuildPhase,
  type RebuildStep,
  type SharingRecord,
  Unavailable,
  VersionConflict,
  VersionContent,
  type VersionRecord,
} from "@keepstuff/core";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { BLOB_PREFIX, compareBlobs, DAMAGED_ITEMS } from "./blobs.ts";
import { inBucket } from "./bucket.ts";
import { all, batch, first, run, type Statement } from "./database.ts";
import { assertFilesReady, mediaTypeOf } from "./files.ts";
import {
  applyRevocations,
  confirmWithdrawals,
  findLastSharing,
  findUnknownVersion,
  findVersionRecord,
  isRecordName,
  JOURNAL,
  journalDeletion,
  journalForgotten,
  journalKey,
  journalSharing,
  journalVersion,
  type LastSharing,
  listSharing,
  listUnknownFolders,
  parseRecord,
  retryPendingJournal,
  type SharingDecision,
  unreadableRecord,
} from "./journal.ts";
import { finishRebuild, startRebuild } from "./maintenance.ts";
import { setSharing } from "./sharing.ts";
import { type Actor, now } from "./state.ts";
import { confirmRebuild, rebuildBatch } from "./system-state.ts";

/**
 * Rebuilding replays journal records into D1 after it was lost or rewound. Every step can run
 * again safely, and withdrawals are replayed first so nothing withdrawn comes back.
 *
 * Records come from the journal or from a backup. Those of the journal are durable already. Those
 * of a backup stay marked as pending in D1 until this installation's own journal has them.
 */
type Origin = "backup" | { readonly rebuild: string };

const replay = <Row extends object = object>(origin: Origin, statements: readonly Statement[]) =>
  origin === "backup" ? batch<Row>(statements) : rebuildBatch<Row>(origin.rebuild, statements);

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
    }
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
      if (record.type === "sharing") yield* replaySharing(actor, record, { rebuild });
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

const isIntact = Effect.fnUntraced(function* (record: VersionRecord) {
  const areStored = record.files.every(({ sha256, r2Key }) =>
    r2Key?.startsWith(`${BLOB_PREFIX}${sha256}/`),
  );
  return areStored && (yield* fingerprint(record)) === record.fingerprint;
});

const checkFiles = Effect.fn("checkFiles")(function* (rebuild: string, after: string) {
  // Uploads never remove a copy again, so one that has just arrived can be used as well.
  const { lost, next, checked } = yield* compareBlobs(after, yield* now, (statements) =>
    rebuildBatch(rebuild, statements),
  );
  const rows = yield* all<{ sha256: string }>(
    `SELECT DISTINCT sha256 FROM (${DAMAGED_ITEMS})
     WHERE sha256 IN (SELECT value FROM json_each(?1))`,
    JSON.stringify(lost.map((row) => row.sha256)),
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
const HIGHEST_REVISION = 1e12;

/**
 * Adds a record from a backup, and writes it to this installation's own journal. What the journal
 * already knows is later than the backup, and a rebuild brings that back.
 */
export const importRecord = Effect.fn("importRecord")(function* (
  actor: Actor,
  record: DurableRecord,
) {
  const isTooHigh =
    record.type === "sharing"
      ? record.revision > HIGHEST_REVISION
      : (record.type === "version" ? record.version : record.latestVersion) > HIGHEST_VERSION;
  if (isTooHigh) {
    return yield* new InvalidInput({
      message: `The ${record.type} of "${record.itemId}" is damaged`,
    });
  }
  switch (record.type) {
    case "deletion":
      yield* replayDeletion(actor, record, "backup");
      return yield* journalDeletion(record.itemId);
    case "version":
      return yield* importVersion(actor, record);
    case "sharing":
      return yield* importSharing(actor, record);
  }
});

type ImportedInto = SharingDecision & {
  is_withdrawing: number;
  latest_version: number;
  has_conflict: number;
  deleted_at: string | null;
};

const importSharing = Effect.fn("importSharing")(function* (actor: Actor, record: SharingRecord) {
  const { itemId } = record;
  const before = yield* first<ImportedInto>(
    `SELECT sharing_revision, visibility, public_id, ${IS_WITHDRAWING} AS is_withdrawing,
            latest_version, has_conflict, deleted_at
     FROM items WHERE id = ?1`,
    itemId,
  );
  if (before?.deleted_at) return; // That settles who can see it.
  if (record.visibility !== "private" && !before?.latest_version) {
    return yield* new InvalidInput({
      message: `Restore a version of "${itemId}" before sharing it`,
    });
  }
  let revision = before?.sharing_revision ?? 0;
  // Has to get its number first. Only then is it known whether the record is the later decision.
  if (before?.is_withdrawing) revision = (yield* journalSharing(itemId, before)) ?? revision;
  const last = yield* findLastSharing(itemId);
  const own = before && { ...before, sharing_revision: revision };
  const later = yield* findLater(record, last, own);
  // Without an older record, there is nothing that a rebuild could bring back.
  if (!before) return last && later ? yield* journalForgotten(later) : undefined;
  // The journal gets to know the record, or what D1 has and R2 has lost, if that is even later. An
  // item with a conflict only ever loses readers by a record, but R2 may not know those either.
  const isLost = before.sharing_revision > (last?.revision ?? 0);
  const isRepair = isLost && (!later || before.sharing_revision > later.revision);
  const shares = isRepair
    ? before.visibility !== "private"
    : later && later.visibility !== "private" && (isLost || !before.has_conflict);
  if (shares) yield* confirmVersionsKnown(itemId);
  if (later) yield* replaySharing(actor, later, "backup", revision);
  // R2 may have lost what D1 counts on, or an earlier attempt of this import did not get to write
  // it. If the record did not replace that, it is written now.
  const lost = yield* run(
    `UPDATE items SET sharing_journaled = MIN(sharing_journaled, ?2)
     WHERE id = ?1 AND deleted_at IS NULL AND sharing_revision > ?2`,
    itemId,
    last?.revision ?? 0,
  );
  if (later || lost > 0) yield* journalSharing(itemId);
});

/**
 * The backup says nothing about versions that only the journal has. If sharing comes before them, a
 * rebuild would show them to its readers. After it, the CLI finds them and compares them itself.
 */
const confirmVersionsKnown = Effect.fn("confirmVersionsKnown")(function* (itemId: string) {
  const version = yield* findUnknownVersion(itemId);
  if (version === null) return;
  const message = `Only the journal has version ${version} of "${itemId}". Rebuild first, then import again`;
  return yield* new InvalidInput({ message });
});

/**
 * Returns what an import has to apply: the record, if nothing here is as late. Decisions with the
 * same number come from different histories, and nobody knows which one is later. So only those
 * people remain whom all of them let in, by a new decision, unless they are the same.
 */
const findLater = Effect.fn("findLater")(function* (
  record: SharingRecord,
  last: LastSharing | null,
  own: SharingDecision | null,
) {
  const { revision } = record;
  // What D1 has is compared when the record is applied, unless the journal has to be as well.
  if (!last || last.revision < revision) return record;
  if (last.revision > revision || (own?.sharing_revision ?? 0) > revision) return null;
  const stored = yield* readRecord(last.key);
  if (stored.type !== "sharing") return null;
  const rivals: Access[] = [record];
  if (own?.sharing_revision === revision) {
    rivals.push({ visibility: own.visibility, publicId: own.public_id });
  }
  if (rivals.every((rival) => isSame(rival, stored))) {
    // Nothing is new to the journal, but D1 may not have it yet. A withdrawal cannot come too soon.
    return record.visibility === "private" && own && own.sharing_revision < revision
      ? record
      : null;
  }
  const next: SharingRecord = {
    ...record,
    ...rivals.reduce(whomBothLetIn, stored),
    revision: revision + 1,
  };
  return next;
});

type Access = Pick<SharingRecord, "visibility" | "publicId">;
const NOBODY: Access = { visibility: "private", publicId: null };
/** Older records of a withdrawal still name the key. */
const isSame = (a: Access, b: Access) =>
  a.visibility === b.visibility && (a.visibility === "private" || a.publicId === b.publicId);
const whomBothLetIn = (a: Access, b: Access): Access => {
  if (a.visibility === "private" || b.visibility === "private") return NOBODY;
  if (a.publicId !== b.publicId) return NOBODY;
  return { visibility: a.visibility === "link" ? "link" : b.visibility, publicId: a.publicId };
};

/**
 * Makes an item private before an import adds a version that nobody may have agreed to share. The
 * journal may know a decision that D1 does not, and a rebuild must not apply it to that version. So
 * the withdrawal is in the journal, behind everything else, once this has succeeded.
 */
export const withdrawForImport = Effect.fn("withdrawForImport")(function* (
  actor: Actor,
  itemId: string,
) {
  if (yield* first("SELECT 1 FROM items WHERE id = ?1", itemId)) {
    const { journalPending } = yield* setSharing(actor, itemId, { visibility: "private" });
    // The item may have been shared again while that was being recorded.
    const isPrivate = yield* first(
      "SELECT 1 FROM items WHERE id = ?1 AND visibility = 'private'",
      itemId,
    );
    if (isPrivate && !journalPending) return;
    return yield* new Unavailable({ message: "The withdrawal could not be recorded. Try again" });
  }
  const last = yield* findLastSharing(itemId);
  if (!last) return;
  yield* journalForgotten({
    schemaVersion: RECORD_SCHEMA_VERSION,
    type: "sharing",
    itemId,
    revision: last.revision + 1,
    visibility: "private",
    publicId: null,
  });
});

const importVersion = Effect.fn("importVersion")(function* (actor: Actor, record: VersionRecord) {
  const { itemId, version } = record;
  const checked = yield* checkImportedVersion(record);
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
  // As with sharing, R2 may have lost what D1 counts on.
  if (!isJournaled || !journaled) yield* journalVersion(itemId, version);
});

const markConflict = (itemId: string) =>
  run("UPDATE items SET has_conflict = 1 WHERE id = ?1 AND deleted_at IS NULL", itemId);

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

const replayDeletion = Effect.fn("replayDeletion")(function* (
  actor: Actor,
  record: DeletionRecord,
  origin: Origin,
) {
  yield* replay(origin, [
    [
      `INSERT INTO items (id, workspace_id, latest_version, created_by, created_at, updated_at,
                          deleted_at, deleted_by, tombstoned_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?5, ?5, ?4, ?6)
       ON CONFLICT (id) DO UPDATE SET
         latest_version = MAX(latest_version, excluded.latest_version),
         deleted_at = COALESCE(deleted_at, excluded.deleted_at),
         deleted_by = COALESCE(deleted_by, excluded.deleted_by),
         tombstoned_at = COALESCE(excluded.tombstoned_at, tombstoned_at)`,
      record.itemId,
      actor.workspaceId,
      record.latestVersion,
      record.deletedBy,
      record.deletedAt,
      origin === "backup" ? null : yield* now,
    ],
  ]);
});

/** True once D1 holds this very version. The fingerprint covers the list of files. */
const HAS_VERSION = `EXISTS (SELECT 1 FROM versions
  WHERE item_id = ?1 AND version = ?2 AND fingerprint = ?3)`;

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
  const identity = [itemId, version, record.fingerprint];
  const results = yield* replay<{
    deleted_at: string | null;
    fingerprint: string | null;
    journaled_at: string | null;
  }>(origin, [
    [
      `INSERT INTO items (id, workspace_id, created_by, created_at, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?4) ON CONFLICT (id) DO NOTHING`,
      itemId,
      actor.workspaceId,
      record.publishedBy,
      record.publishedAt,
    ],
    [
      `INSERT INTO versions (item_id, version, workspace_id, title, summary, tags, fingerprint,
                             published_by, published_at, journaled_at)
       SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10
       FROM items WHERE id = ?1 AND has_conflict = 0
         AND (deleted_at IS NULL OR (?11 AND purged_at IS NULL))
       ON CONFLICT (item_id, version) DO NOTHING`,
      itemId,
      version,
      actor.workspaceId,
      record.title,
      record.summary,
      JSON.stringify(record.tags),
      record.fingerprint,
      record.publishedBy,
      record.publishedAt,
      origin === "backup" ? null : restoredAt,
      origin === "backup" ? 0 : 1,
    ],
    [
      `UPDATE items SET has_conflict = 1
       WHERE id = ?1 AND deleted_at IS NULL AND NOT ${HAS_VERSION}`,
      ...identity,
    ],
    // The journal has another version than D1 counts on. Until the owner has settled that, D1
    // is behind, and nothing is cleaned up.
    [
      `UPDATE versions SET journaled_at = NULL
       WHERE item_id = ?1 AND version = ?2 AND fingerprint <> ?3 AND ?4`,
      ...identity,
      origin === "backup" ? 0 : 1,
    ],
    // A known file stays where D1 says. If it is not there, the last phase looks for other copies.
    [
      `INSERT INTO blobs (sha256, r2_key, size, created_at)
       SELECT value ->> 'sha256', value ->> 'r2Key', value ->> 'size', ?5 FROM json_each(?4)
       WHERE value ->> 'r2Key' IS NOT NULL AND ${HAS_VERSION} GROUP BY value ->> 'sha256'
       ON CONFLICT (sha256) DO NOTHING`,
      ...identity,
      files,
      restoredAt,
    ],
    [
      `INSERT INTO version_files (item_id, version, kind, path, sha256, media_type)
       SELECT ?1, ?2, value ->> 'kind', value ->> 'path', value ->> 'sha256',
              value ->> 'mediaType'
       FROM json_each(?4) WHERE ${HAS_VERSION}
       ON CONFLICT (item_id, version, kind, path) DO NOTHING`,
      ...identity,
      files,
    ],
    [
      `UPDATE items SET latest_version = MAX(latest_version, ?2),
                        updated_at = MAX(updated_at, ?4) WHERE id = ?1 AND ${HAS_VERSION}`,
      ...identity,
      record.publishedAt,
    ],
    [
      `SELECT i.deleted_at, v.fingerprint, v.journaled_at FROM items i
       LEFT JOIN versions v ON v.item_id = i.id AND v.version = ?2 WHERE i.id = ?1`,
      itemId,
      version,
    ],
  ]);
  const stored = results.at(-1)?.[0];
  if (stored?.deleted_at) return { hasConflict: false, isJournaled: true };
  return {
    hasConflict: stored?.fingerprint !== record.fingerprint,
    isJournaled: stored?.journaled_at != null,
  };
});

/** The item was made private, and the journal does not know that yet. */
const IS_WITHDRAWING = "(visibility = 'private' AND sharing_revision > sharing_journaled)";

/**
 * Applies a sharing record if D1 does not have a later one. After a conflict, the record was made
 * for other content, so it may only close the item, and its key does not open this one. If D1 has
 * another key than the record, a withdrawal may have come between the two, which still holds. Nor
 * does a record undo a withdrawal that is still pending, or that was made since an import has read
 * the revision `before` it.
 *
 * D1 may also count on a decision with the number of the record that is another one, if both D1 and
 * R2 were restored. Then nobody knows which is later, and the item is only shown to those who both
 * let in.
 *
 * In all these cases, the state that results is a new decision. It goes behind the record, and stays
 * pending until the journal has it.
 */
function replaySharing(
  actor: Actor,
  record: SharingRecord,
  origin: Origin,
  before: number | null = null,
) {
  const isNew = `(has_conflict = 1 OR ${IS_WITHDRAWING} OR sharing_revision = ?5
                  OR (?7 IS NOT NULL AND visibility = 'private' AND sharing_revision <> ?7))`;
  const narrows = "(?3 = 'link' AND visibility = 'public')";
  const closes = `(?3 = 'private' OR public_id IS NOT ?4 OR (has_conflict = 1 AND ${narrows}))`;
  const orNew = (value: string, current: string, closed: string) =>
    `CASE WHEN NOT ${isNew} OR (NOT ${closes} AND ${narrows}) THEN ${value}
          WHEN ${closes} THEN ${closed} ELSE ${current} END`;
  return replay(origin, [
    [
      `UPDATE items SET
         visibility = ${orNew("?3", "visibility", "'private'")},
         public_id = ${orNew("?4", "public_id", "NULL")},
         sharing_revision = ?5 + ${isNew},
         sharing_journaled = CASE WHEN ?6 AND NOT ${isNew} THEN ?5 ELSE ?5 + ${isNew} - 1 END
       WHERE id = ?1 AND workspace_id = ?2 AND deleted_at IS NULL
         AND (sharing_revision < ?5
              OR (sharing_revision = ?5 AND (sharing_journaled = ?5 OR NOT ?6)
                  AND (visibility <> ?3 OR (?3 <> 'private' AND public_id IS NOT ?4))))
         AND (?3 = 'private' OR latest_version > 0)`,
      record.itemId,
      actor.workspaceId,
      record.visibility,
      // Older records of a withdrawal still hold the key, which must not come back with it.
      record.visibility === "private" ? null : record.publicId,
      record.revision,
      origin === "backup" ? 0 : 1,
      before,
    ],
  ]);
}
