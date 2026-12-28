import {
  AppError,
  type DeletionRecord,
  type DurableRecord,
  fingerprint,
  type SharingRecord,
  schemas,
  type VersionRecord,
} from "@keepstuff/core";
import { BLOB_PREFIX, compareBlobs, DAMAGED_ITEMS } from "./blobs.ts";
import { assertFilesReady, mediaTypeOf } from "./files.ts";
import {
  applyRevocations,
  countPendingJournal,
  findLastSharing,
  findVersionRecord,
  JOURNAL,
  journalDeletion,
  journalKey,
  journalSharing,
  journalVersion,
  parseRecord,
  retryPendingJournal,
} from "./journal.ts";
import { forgetConflicts, noteRebuild } from "./maintenance.ts";
import { type Actor, now, type Store } from "./store.ts";

/**
 * Rebuilding replays journal records into D1 after it was lost or rewound. Every step can run
 * again safely, and withdrawals are replayed first so nothing withdrawn comes back.
 *
 * Records come from the journal or from a backup. Those of the journal are durable already. Those
 * of a backup stay marked as pending in D1 until this installation's own journal has them.
 */
type Origin = "journal" | "backup";

/** Records of full versions are large, so a step reads only a few into memory at once. */
const RECORDS_PER_STEP = 20;
const PHASES = ["revocations", "deletions", "versions", "sharing", "files"] as const;
type Phase = (typeof PHASES)[number];

export type RebuildStep = {
  phase: Phase;
  processed: number;
  /** Files a live version or draft needs that are missing from R2. */
  missingFiles: string[];
  /** Versions, as "id v2", that were left out because D1 has used the number for other content. */
  conflicts: string[];
  nextCursor: string | null;
};

export async function rebuildStep(
  store: Store,
  actor: Actor,
  cursor: string | null,
): Promise<RebuildStep> {
  if (cursor === null) await prepareRebuild(store);
  const { phase, position } = parseCursor(cursor);
  const step = await runPhase(store, actor, phase, position);

  const nextPhase = PHASES[PHASES.indexOf(phase) + 1];
  const nextCursor = step.nextPosition
    ? `${phase}:${step.nextPosition}`
    : nextPhase
      ? `${nextPhase}:`
      : null;
  if (nextCursor === null) await noteRebuild(store);
  const { processed, missingFiles, conflicts } = step;
  return { phase, processed, missingFiles, conflicts, nextCursor };
}

/** Older records must not win over a withdrawal only because the journal does not know it yet. */
async function prepareRebuild(store: Store): Promise<void> {
  await retryPendingJournal(store);
  if ((await countPendingJournal(store, ["revocations", "deletions", "sharing"])) > 0) {
    throw new AppError("UNAVAILABLE", "Some withdrawals are not in the journal yet. Try again");
  }
  await forgetConflicts(store);
}

function parseCursor(cursor: string | null): { phase: Phase; position: string | undefined } {
  if (cursor === null) return { phase: PHASES[0], position: undefined };
  const separator = cursor.indexOf(":");
  const phase = PHASES.find((name) => name === cursor.slice(0, separator));
  if (!phase) throw new AppError("INVALID_INPUT", "The rebuild cursor is not valid");
  return { phase, position: cursor.slice(separator + 1) || undefined };
}

type StepResult = Omit<RebuildStep, "phase" | "nextCursor"> & { nextPosition: string | undefined };
const NOTHING_FOUND = { missingFiles: [], conflicts: [] };

async function runPhase(
  store: Store,
  actor: Actor,
  phase: Phase,
  position: string | undefined,
): Promise<StepResult> {
  switch (phase) {
    case "revocations": {
      const { processed, cursor } = await applyRevocations(store, position);
      return { ...NOTHING_FOUND, processed, nextPosition: cursor };
    }
    case "sharing":
      return replaySharingPage(store, actor, position);
    case "files":
      return checkFiles(store, position ?? "");
    default:
      return replayJournalPage(store, actor, JOURNAL[phase], position);
  }
}

async function replayJournalPage(
  store: Store,
  actor: Actor,
  prefix: string,
  cursor: string | undefined,
): Promise<StepResult> {
  const page = await store.bucket.list({ prefix, cursor, limit: RECORDS_PER_STEP });
  const records = await Promise.all(page.objects.map(({ key }) => readRecord(store, key)));
  const conflicts: string[] = [];
  for (const record of records) {
    if (record.type === "deletion") await replayDeletion(store, actor, record, "journal");
    else if (record.type === "version") {
      const { hasConflict } = await replayVersion(store, actor, record, "journal");
      if (hasConflict) conflicts.push(`${record.itemId} v${record.version}`);
    }
  }
  return {
    ...NOTHING_FOUND,
    processed: page.objects.length,
    conflicts,
    nextPosition: page.truncated ? page.cursor : undefined,
  };
}

/** Applies the last decision about each item. The ones before it no longer matter. */
async function replaySharingPage(
  store: Store,
  actor: Actor,
  cursor: string | undefined,
): Promise<StepResult> {
  const page = await store.bucket.list({
    prefix: JOURNAL.sharing,
    delimiter: "/",
    cursor,
    limit: RECORDS_PER_STEP,
  });
  await Promise.all(
    page.delimitedPrefixes.map(async (prefix) => {
      const last = await findLastSharing(store, prefix.split("/")[2] ?? "");
      if (!last) return;
      const record = await readRecord(store, last.key);
      if (record.type === "sharing") await replaySharing(store, actor, record, "journal").run();
    }),
  );
  return {
    ...NOTHING_FOUND,
    processed: page.delimitedPrefixes.length,
    nextPosition: page.truncated ? page.cursor : undefined,
  };
}

/** Stops the rebuild: skipping a damaged record could bring back what it withdrew. */
async function readRecord({ bucket }: Store, key: string): Promise<DurableRecord> {
  const object = await bucket.get(key);
  if (!object) throw new AppError("UNAVAILABLE", `Journal record ${key} was just removed`);
  const record = await parseRecord(object);
  const isReadable =
    record !== null &&
    journalKey(record) === key &&
    (record.type !== "version" || (await isIntact(record)));
  if (!isReadable) throw new AppError("INTERNAL", `Journal record ${key} is not readable`);
  return record;
}

async function isIntact(record: VersionRecord): Promise<boolean> {
  const areStored = record.files.every(({ sha256, r2Key }) =>
    r2Key?.startsWith(`${BLOB_PREFIX}${sha256}/`),
  );
  return areStored && (await fingerprint(record)) === record.fingerprint;
}

async function checkFiles(store: Store, after: string): Promise<StepResult> {
  // Nothing uploads files while a rebuild runs, so there is no upload in progress to allow for.
  const { lost, next, checked } = await compareBlobs(store, after, now());
  const { results } = await store.db
    .prepare(
      `SELECT DISTINCT sha256 FROM (${DAMAGED_ITEMS})
       WHERE sha256 IN (SELECT value FROM json_each(?1))`,
    )
    .bind(JSON.stringify(lost.map((row) => row.sha256)))
    .all<{ sha256: string }>();
  return {
    ...NOTHING_FOUND,
    processed: checked,
    missingFiles: results.map((row) => row.sha256),
    nextPosition: next ?? undefined,
  };
}

/**
 * Adds a record from a backup, and writes it to this installation's own journal. What the journal
 * already knows is later than the backup, and a rebuild brings that back.
 */
export async function importRecord(
  store: Store,
  actor: Actor,
  record: DurableRecord,
): Promise<void> {
  switch (record.type) {
    case "deletion":
      await replayDeletion(store, actor, record, "backup");
      return journalDeletion(store, record.itemId);
    case "version":
      return importVersion(store, actor, record);
    case "sharing": {
      const last = await findLastSharing(store, record.itemId);
      if (last && last.revision >= record.revision) return;
      await replaySharing(store, actor, record, "backup").run();
      return journalSharing(store, record.itemId);
    }
  }
}

async function importVersion(store: Store, actor: Actor, record: VersionRecord): Promise<void> {
  const { itemId, version } = record;
  const checked = await checkImportedVersion(store, record);
  let journaled: R2ObjectBody | null;
  try {
    journaled = await findVersionRecord(store, checked);
  } catch (error) {
    // The journal has another version. What follows in the backup is about that one's rival. A
    // failed download says nothing.
    if (error instanceof AppError) await markConflict(store, itemId).run();
    throw error;
  }
  const { hasConflict, isJournaled } = await replayVersion(store, actor, checked, "backup");
  if (hasConflict) {
    throw new AppError("VERSION_CONFLICT", `"${itemId}" already has another version ${version}`);
  }
  // As with sharing, R2 may have lost what D1 counts on.
  if (!isJournaled || !journaled) await journalVersion(store, itemId, version);
}

const markConflict = ({ db }: Store, itemId: string) =>
  db.prepare("UPDATE items SET has_conflict = 1 WHERE id = ?1 AND deleted_at IS NULL").bind(itemId);

/** Holds a version from outside to the rules of a normal publish. */
async function checkImportedVersion(store: Store, record: VersionRecord): Promise<VersionRecord> {
  const { success, data: content } = schemas.versionContent.safeParse(record);
  if (!success || (await fingerprint(content)) !== record.fingerprint) {
    const name = `"${record.itemId}" version ${record.version}`;
    throw new AppError("INVALID_INPUT", `The record of ${name} is damaged`);
  }
  await assertFilesReady(store, content.files);
  // Storage keys from another bucket mean nothing here. The files were uploaded again.
  const files = record.files.map(({ r2Key: _, ...file }) => ({
    ...file,
    mediaType: mediaTypeOf(file),
  }));
  // The parsed content is what the fingerprint belongs to, for example without outer spaces.
  const { title, summary, tags } = content;
  return { ...record, title, summary, tags, files };
}

function replayDeletion({ db }: Store, actor: Actor, record: DeletionRecord, origin: Origin) {
  return db
    .prepare(
      `INSERT INTO items (id, workspace_id, latest_version, created_by, created_at, updated_at,
                          deleted_at, deleted_by, tombstoned_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?5, ?5, ?4, ?6)
       ON CONFLICT (id) DO UPDATE SET
         latest_version = MAX(latest_version, excluded.latest_version),
         deleted_at = COALESCE(deleted_at, excluded.deleted_at),
         deleted_by = COALESCE(deleted_by, excluded.deleted_by),
         tombstoned_at = COALESCE(excluded.tombstoned_at, tombstoned_at)`,
    )
    .bind(
      record.itemId,
      actor.workspaceId,
      record.latestVersion,
      record.deletedBy,
      record.deletedAt,
      origin === "journal" ? now() : null,
    )
    .run();
}

/** True once D1 holds this very version. The fingerprint covers the list of files. */
const HAS_VERSION = `EXISTS (SELECT 1 FROM versions
  WHERE item_id = ?1 AND version = ?2 AND fingerprint = ?3)`;

/**
 * Adds a version unless its number is taken. The transaction itself decides that, so the files of
 * two versions cannot mix. An item with a conflict gets nothing more: later versions belong to the
 * same other history, and one of them would become the page that readers see.
 */
async function replayVersion(
  { db }: Store,
  actor: Actor,
  record: VersionRecord,
  origin: Origin,
): Promise<{ hasConflict: boolean; isJournaled: boolean }> {
  const { itemId, version } = record;
  const files = JSON.stringify(record.files);
  const restoredAt = now();
  const identity = [itemId, version, record.fingerprint];
  const results = await db.batch<{
    deleted_at: string | null;
    fingerprint: string | null;
    journaled_at: string | null;
  }>([
    db
      .prepare(
        `INSERT INTO items (id, workspace_id, created_by, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?4) ON CONFLICT (id) DO NOTHING`,
      )
      .bind(itemId, actor.workspaceId, record.publishedBy, record.publishedAt),
    db
      .prepare(
        `INSERT INTO versions (item_id, version, workspace_id, title, summary, tags, fingerprint,
                               published_by, published_at, journaled_at)
         SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10
         FROM items WHERE id = ?1 AND deleted_at IS NULL AND has_conflict = 0
         ON CONFLICT (item_id, version) DO NOTHING`,
      )
      .bind(
        itemId,
        version,
        actor.workspaceId,
        record.title,
        record.summary,
        JSON.stringify(record.tags),
        record.fingerprint,
        record.publishedBy,
        record.publishedAt,
        origin === "journal" ? restoredAt : null,
      ),
    db
      .prepare(
        `UPDATE items SET has_conflict = 1
         WHERE id = ?1 AND deleted_at IS NULL AND NOT ${HAS_VERSION}`,
      )
      .bind(...identity),
    // The journal has another version than D1 counts on. Until the owner has settled that, D1
    // is behind, and nothing is cleaned up.
    db
      .prepare(
        `UPDATE versions SET journaled_at = NULL
         WHERE item_id = ?1 AND version = ?2 AND fingerprint <> ?3 AND ?4`,
      )
      .bind(...identity, origin === "journal" ? 1 : 0),
    // A known file stays where D1 says. If it is not there, the last phase looks for other copies.
    db
      .prepare(
        `INSERT INTO blobs (sha256, r2_key, size, created_at)
         SELECT value ->> 'sha256', value ->> 'r2Key', value ->> 'size', ?5 FROM json_each(?4)
         WHERE value ->> 'r2Key' IS NOT NULL AND ${HAS_VERSION} GROUP BY value ->> 'sha256'
         ON CONFLICT (sha256) DO NOTHING`,
      )
      .bind(...identity, files, restoredAt),
    db
      .prepare(
        `INSERT INTO version_files (item_id, version, kind, path, sha256, media_type)
         SELECT ?1, ?2, value ->> 'kind', value ->> 'path', value ->> 'sha256',
                value ->> 'mediaType'
         FROM json_each(?4) WHERE ${HAS_VERSION}
         ON CONFLICT (item_id, version, kind, path) DO NOTHING`,
      )
      .bind(...identity, files),
    db
      .prepare(
        `UPDATE items SET latest_version = MAX(latest_version, ?2),
                          updated_at = MAX(updated_at, ?4) WHERE id = ?1 AND ${HAS_VERSION}`,
      )
      .bind(...identity, record.publishedAt),
    db
      .prepare(
        `SELECT i.deleted_at, v.fingerprint, v.journaled_at FROM items i
         LEFT JOIN versions v ON v.item_id = i.id AND v.version = ?2 WHERE i.id = ?1`,
      )
      .bind(itemId, version),
  ]);
  const stored = results.at(-1)?.results[0];
  if (stored?.deleted_at) return { hasConflict: false, isJournaled: true };
  return {
    hasConflict: stored?.fingerprint !== record.fingerprint,
    isJournaled: stored?.journaled_at != null,
  };
}

/**
 * Applies a sharing record if D1 does not have a later one. After a conflict, the record was made
 * for other content, so it may only close the item, and its key does not open this one. The state
 * that results is then a new decision, which stays pending until the journal has it.
 */
function replaySharing({ db }: Store, actor: Actor, record: SharingRecord, origin: Origin) {
  const closes = "(?3 = 'private' OR (?3 = 'link' AND visibility = 'public'))";
  const unlessForOther = (value: string, current: string, closed: string) =>
    `CASE WHEN has_conflict = 0 THEN ${value} WHEN ${closes} THEN ${closed} ELSE ${current} END`;
  return db
    .prepare(
      `UPDATE items SET
         visibility = ${unlessForOther("?3", "visibility", "'private'")},
         public_id = ${unlessForOther("?4", "public_id", "NULL")},
         sharing_revision = ?5 + has_conflict,
         sharing_journaled = CASE WHEN has_conflict = 0 AND ?6 THEN ?5 ELSE ?5 + has_conflict - 1 END
       WHERE id = ?1 AND workspace_id = ?2 AND deleted_at IS NULL AND sharing_revision < ?5
         AND (?3 = 'private' OR latest_version > 0)`,
    )
    .bind(
      record.itemId,
      actor.workspaceId,
      record.visibility,
      // Older records of a withdrawal still hold the key, which must not come back with it.
      record.visibility === "private" ? null : record.publicId,
      record.revision,
      origin === "journal" ? 1 : 0,
    );
}
