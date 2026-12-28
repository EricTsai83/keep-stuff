import {
  AppError,
  type DeletionRecord,
  type DurableRecord,
  durableRecordSchema,
  type SharingRecord,
  type VersionRecord,
} from "@keepstuff/core";
import { JOURNAL, journalVersion, writeRecord } from "./journal.ts";
import { type Actor, now, type Store } from "./store.ts";

/**
 * Rebuilding replays journal records into D1 after it was lost or rewound. Every step can run
 * again safely, and deletions are replayed first so nothing withdrawn comes back.
 */

/** Small enough for the 50 subrequests of the Workers free plan. */
const RECORDS_PER_STEP = 20;
const PHASES = ["deletions", "versions", "sharing", "files"] as const;
type Phase = (typeof PHASES)[number];

export type RebuildStep = {
  phase: Phase;
  processed: number;
  /** Files a live version needs that are missing from R2. */
  missingFiles: string[];
  nextCursor: string | null;
};

export async function rebuildStep(
  store: Store,
  actor: Actor,
  cursor: string | null,
): Promise<RebuildStep> {
  const { phase, position } = parseCursor(cursor);
  const step =
    phase === "files"
      ? await checkFiles(store, position)
      : await replayJournalPage(store, actor, JOURNAL[phase], position);

  const nextPhase = PHASES[PHASES.indexOf(phase) + 1];
  const nextCursor = step.nextPosition
    ? `${phase}:${step.nextPosition}`
    : nextPhase
      ? `${nextPhase}:`
      : null;
  return { phase, processed: step.processed, missingFiles: step.missingFiles, nextCursor };
}

function parseCursor(cursor: string | null): { phase: Phase; position: string | undefined } {
  if (cursor === null) return { phase: PHASES[0], position: undefined };
  const separator = cursor.indexOf(":");
  const phase = PHASES.find((name) => name === cursor.slice(0, separator));
  if (!phase) throw new AppError("INVALID_INPUT", "The rebuild cursor is not valid");
  return { phase, position: cursor.slice(separator + 1) || undefined };
}

type StepResult = { processed: number; missingFiles: string[]; nextPosition: string | undefined };

async function replayJournalPage(
  store: Store,
  actor: Actor,
  prefix: string,
  cursor: string | undefined,
): Promise<StepResult> {
  const page = await store.bucket.list({ prefix, cursor, limit: RECORDS_PER_STEP });
  // In key order: sharing revisions of one item must be applied oldest first.
  for (const { key } of page.objects) {
    const object = await store.bucket.get(key);
    if (!object) continue;
    const record = durableRecordSchema.safeParse(await object.json());
    if (!record.success) throw new AppError("INTERNAL", `Journal record ${key} is not readable`);
    await replayRecord(store, actor, record.data);
  }
  return {
    processed: page.objects.length,
    missingFiles: [],
    nextPosition: page.truncated ? page.cursor : undefined,
  };
}

async function checkFiles({ db, bucket }: Store, after = ""): Promise<StepResult> {
  const { results } = await db
    .prepare(
      `SELECT b.sha256, b.r2_key FROM blobs b
       WHERE b.sha256 > ?1 AND EXISTS (
         SELECT 1 FROM version_files f JOIN items i ON i.id = f.item_id
         WHERE f.sha256 = b.sha256 AND i.deleted_at IS NULL)
       ORDER BY b.sha256 LIMIT ?2`,
    )
    .bind(after, RECORDS_PER_STEP)
    .all<{ sha256: string; r2_key: string }>();
  const objects = await Promise.all(results.map((row) => bucket.head(row.r2_key)));
  return {
    processed: results.length,
    missingFiles: results.filter((_, index) => !objects[index]).map((row) => row.sha256),
    nextPosition: results.length === RECORDS_PER_STEP ? results.at(-1)?.sha256 : undefined,
  };
}

function replayRecord(store: Store, actor: Actor, record: DurableRecord): Promise<unknown> {
  switch (record.type) {
    case "deletion":
      return replayDeletion(store, actor, record);
    case "version":
      return replayVersion(store, actor, record);
    case "sharing":
      return replaySharing(store, actor, record);
  }
}

/** Adds a record from an export, and writes it to this installation's own journal. */
export async function importRecord(
  store: Store,
  actor: Actor,
  record: DurableRecord,
): Promise<void> {
  if (record.type === "version") {
    // Keys from another bucket mean nothing here. The files were uploaded again.
    const files = record.files.map(({ r2Key: _, ...file }) => file);
    await replayVersion(store, actor, { ...record, files });
    await journalVersion(store, record.itemId, record.version);
  } else {
    await replayRecord(store, actor, record);
    await writeRecord(store, record);
  }
}

function replayDeletion({ db }: Store, actor: Actor, record: DeletionRecord) {
  return db
    .prepare(
      `INSERT INTO items (id, workspace_id, latest_version, created_by, created_at, updated_at,
                          deleted_at, deleted_by, tombstoned_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?5, ?5, ?4, ?6)
       ON CONFLICT (id) DO UPDATE SET
         latest_version = MAX(latest_version, excluded.latest_version),
         deleted_at = COALESCE(deleted_at, excluded.deleted_at),
         deleted_by = COALESCE(deleted_by, excluded.deleted_by),
         tombstoned_at = excluded.tombstoned_at`,
    )
    .bind(
      record.itemId,
      actor.workspaceId,
      record.latestVersion,
      record.deletedBy,
      record.deletedAt,
      now(),
    )
    .run();
}

async function replayVersion({ db }: Store, actor: Actor, record: VersionRecord) {
  const { itemId, version } = record;
  const item = await db
    .prepare("SELECT deleted_at FROM items WHERE id = ?1")
    .bind(itemId)
    .first<{ deleted_at: string | null }>();
  if (item?.deleted_at) return;

  const files = JSON.stringify(record.files);
  const restoredAt = now();
  await db.batch([
    // The journal knows the current location of a file even if the rewound row does not.
    db
      .prepare(
        `INSERT INTO blobs (sha256, r2_key, size, created_at)
         SELECT value ->> 'sha256', value ->> 'r2Key', value ->> 'size', ?2 FROM json_each(?1)
         WHERE value ->> 'r2Key' IS NOT NULL GROUP BY value ->> 'sha256'
         ON CONFLICT (sha256) DO UPDATE SET r2_key = excluded.r2_key`,
      )
      .bind(files, restoredAt),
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
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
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
        restoredAt,
      ),
    db
      .prepare(
        `INSERT INTO version_files (item_id, version, kind, path, sha256, media_type)
         SELECT ?1, ?2, value ->> 'kind', value ->> 'path', value ->> 'sha256',
                value ->> 'mediaType'
         FROM json_each(?3) WHERE true
         ON CONFLICT (item_id, version, kind, path) DO NOTHING`,
      )
      .bind(itemId, version, files),
    db
      .prepare(
        `UPDATE items SET latest_version = MAX(latest_version, ?2),
                          updated_at = MAX(updated_at, ?3) WHERE id = ?1`,
      )
      .bind(itemId, version, record.publishedAt),
  ]);
}

function replaySharing({ db }: Store, actor: Actor, record: SharingRecord) {
  return db
    .prepare(
      `UPDATE items SET visibility = ?3, public_id = ?4, sharing_revision = ?5, sharing_journaled = ?5
       WHERE id = ?1 AND workspace_id = ?2 AND deleted_at IS NULL AND sharing_revision < ?5
         AND (?3 = 'private' OR latest_version > 0)`,
    )
    .bind(record.itemId, actor.workspaceId, record.visibility, record.publicId, record.revision)
    .run();
}
