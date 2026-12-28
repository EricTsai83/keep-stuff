import {
  type DeletionRecord,
  type DurableRecord,
  RECORD_SCHEMA_VERSION,
  type SharingRecord,
  type VersionRecord,
  type Visibility,
} from "@keepstuff/core";
import { type FileRow, toStoredFile } from "./files.ts";
import { now, type Store } from "./store.ts";

/**
 * The journal keeps a second copy of what must survive losing or rewinding D1: every version,
 * the sharing history and deletions. Writing it never decides whether an operation succeeded.
 * Records that could not be written stay marked in D1 until the hourly job catches up.
 */
export const JOURNAL = {
  versions: "journal/versions/",
  sharing: "journal/sharing/",
  deletions: "journal/deletions/",
} as const;

const RETRY_BATCH = 100;
/** Zero-padded so that listing keys returns revisions in order. */
const sequence = (value: number) => String(value).padStart(8, "0");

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

export function writeRecord({ bucket }: Store, record: DurableRecord) {
  return bucket.put(journalKey(record), JSON.stringify(record), {
    httpMetadata: { contentType: "application/json" },
  });
}

type SharingRow = {
  id: string;
  public_id: string | null;
  visibility: Visibility;
  sharing_revision: number;
};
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

export async function journalVersion(store: Store, itemId: string, version: number) {
  const { db } = store;
  const [row, { results: files }] = await Promise.all([
    db
      .prepare(
        `SELECT title, summary, tags, fingerprint, published_at, published_by
         FROM versions WHERE item_id = ?1 AND version = ?2`,
      )
      .bind(itemId, version)
      .first<{
        title: string;
        summary: string;
        tags: string;
        fingerprint: string;
        published_at: string;
        published_by: string;
      }>(),
    db
      .prepare(
        `SELECT f.kind, f.path, f.sha256, b.size, f.media_type, b.r2_key
         FROM version_files f JOIN blobs b ON b.sha256 = f.sha256
         WHERE f.item_id = ?1 AND f.version = ?2 ORDER BY f.kind, f.path`,
      )
      .bind(itemId, version)
      .all<FileRow & { r2_key: string }>(),
  ]);
  if (!row) return;

  const record: VersionRecord = {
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
    files: files.map((file) => ({ ...toStoredFile(file), r2Key: file.r2_key })),
  };
  await writeRecord(store, record);
  await db
    .prepare("UPDATE versions SET journaled_at = ?3 WHERE item_id = ?1 AND version = ?2")
    .bind(itemId, version, now())
    .run();
}

export async function journalSharing(store: Store, itemId: string) {
  const row = await store.db
    .prepare(
      `SELECT id, public_id, visibility, sharing_revision FROM items
       WHERE id = ?1 AND sharing_revision > sharing_journaled`,
    )
    .bind(itemId)
    .first<SharingRow>();
  if (!row) return;
  await writeRecord(store, recordOf.sharing(row));
  await store.db
    .prepare("UPDATE items SET sharing_journaled = MAX(sharing_journaled, ?2) WHERE id = ?1")
    .bind(itemId, row.sharing_revision)
    .run();
}

export async function journalDeletion(store: Store, itemId: string) {
  const row = await store.db
    .prepare(
      `SELECT id, latest_version, deleted_at, deleted_by FROM items
       WHERE id = ?1 AND deleted_at IS NOT NULL`,
    )
    .bind(itemId)
    .first<DeletionRow>();
  if (!row) return;
  await writeRecord(store, recordOf.deletion(row));
  await store.db
    .prepare("UPDATE items SET tombstoned_at = ?2 WHERE id = ?1")
    .bind(itemId, now())
    .run();
}

/** Runs a journal write that must not fail the operation it belongs to. */
export async function tryJournal(
  record: DurableRecord["type"],
  itemId: string,
  write: () => Promise<void>,
): Promise<boolean> {
  try {
    await write();
    return true;
  } catch (error) {
    console.error({ event: "journal_failed", record, itemId, error: String(error) });
    return false;
  }
}

const PENDING = {
  versions: `SELECT v.item_id AS id, v.version FROM versions v JOIN items i ON i.id = v.item_id
             WHERE v.journaled_at IS NULL AND i.deleted_at IS NULL`,
  sharing: `SELECT id FROM items WHERE sharing_revision > sharing_journaled AND deleted_at IS NULL`,
  deletions: `SELECT id FROM items WHERE deleted_at IS NOT NULL AND tombstoned_at IS NULL`,
};

/** Writes the records that an earlier operation could not. Withdrawals go first. */
export async function retryPendingJournal(store: Store): Promise<{ failed: number }> {
  const pending = async <Row>(sql: string) =>
    (await store.db.prepare(`${sql} LIMIT ${RETRY_BATCH}`).all<Row>()).results;

  let failed = 0;
  const attempt = async (type: DurableRecord["type"], id: string, write: () => Promise<void>) => {
    if (!(await tryJournal(type, id, write))) failed++;
  };
  for (const { id } of await pending<{ id: string }>(PENDING.deletions)) {
    await attempt("deletion", id, () => journalDeletion(store, id));
  }
  for (const { id } of await pending<{ id: string }>(PENDING.sharing)) {
    await attempt("sharing", id, () => journalSharing(store, id));
  }
  for (const { id, version } of await pending<{ id: string; version: number }>(PENDING.versions)) {
    await attempt("version", id, () => journalVersion(store, id, version));
  }
  return { failed };
}

export async function countPendingJournal({ db }: Store): Promise<number> {
  const counts = Object.values(PENDING).map((sql) => `(SELECT COUNT(*) FROM (${sql}))`);
  const row = await db.prepare(`SELECT ${counts.join(" + ")} AS total`).first<{ total: number }>();
  return row?.total ?? 0;
}

/** Drops an item's version and sharing records. Its deletion record stays forever. */
export async function removeItemJournal({ bucket }: Store, itemId: string): Promise<void> {
  for (const prefix of [JOURNAL.versions, JOURNAL.sharing]) {
    let page: R2Objects;
    do {
      page = await bucket.list({ prefix: `${prefix}${itemId}/` });
      if (page.objects.length > 0) await bucket.delete(page.objects.map((object) => object.key));
    } while (page.truncated);
  }
}
