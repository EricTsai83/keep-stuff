import { AppError, LIMITS } from "@keepstuff/core";
import { now, type Store } from "./store.ts";

export const BLOB_PREFIX = "blobs/";

/** Uploads and unreferenced files younger than this are never cleaned up. */
const GRACE_MS = 24 * 60 * 60 * 1000;
const SWEEP_PAGE = 1000;

export async function findMissingBlobs({ db }: Store, hashes: string[]): Promise<string[]> {
  const { results } = await db
    .prepare(
      `SELECT value AS sha256 FROM json_each(?1)
       WHERE value NOT IN (SELECT sha256 FROM blobs)
       GROUP BY value`,
    )
    .bind(JSON.stringify(hashes))
    .all<{ sha256: string }>();
  return results.map((row) => row.sha256);
}

/**
 * Stores one file. Each upload gets its own key, so cleaning up an old copy can never remove a
 * copy that was just uploaded again.
 */
export async function putBlob(
  { db, bucket }: Store,
  sha256: string,
  body: ReadableStream,
  size: number,
): Promise<void> {
  if (size > LIMITS.fileBytes) {
    throw new AppError("INVALID_INPUT", `A file can hold at most ${LIMITS.fileBytes} bytes`);
  }
  const key = `${BLOB_PREFIX}${sha256}/${crypto.randomUUID()}`;
  try {
    await bucket.put(key, body, { sha256 });
  } catch (error) {
    if (isChecksumMismatch(error)) {
      throw new AppError("INVALID_INPUT", "The uploaded bytes do not match their SHA-256");
    }
    throw error;
  }
  const { meta } = await db
    .prepare(
      `INSERT INTO blobs (sha256, r2_key, size, created_at) VALUES (?1, ?2, ?3, ?4)
       ON CONFLICT (sha256) DO NOTHING`,
    )
    .bind(sha256, key, size, now())
    .run();
  if (meta.changes === 0) await bucket.delete(key);
}

/** R2 reports a failed integrity check as error 10037. */
function isChecksumMismatch(error: unknown): boolean {
  return error instanceof Error && error.message.includes("(10037)");
}

/** Removes files no version or draft uses, then R2 objects D1 does not know about. */
export async function sweepBlobs(store: Store, at = Date.now()): Promise<{ removed: number }> {
  const cutoff = new Date(at - GRACE_MS);
  const unreferenced = await deleteUnreferencedBlobs(store, cutoff);
  const orphans = await deleteOrphanObjects(store, cutoff);
  return { removed: unreferenced + orphans };
}

async function deleteUnreferencedBlobs({ db, bucket }: Store, cutoff: Date): Promise<number> {
  // The row goes first. A publish racing with this fails on its foreign key and uploads again.
  const { results } = await db
    .prepare(
      `DELETE FROM blobs
       WHERE created_at < ?1
         AND NOT EXISTS (SELECT 1 FROM version_files f WHERE f.sha256 = blobs.sha256)
         AND NOT EXISTS (SELECT 1 FROM draft_files f WHERE f.sha256 = blobs.sha256)
       RETURNING r2_key`,
    )
    .bind(cutoff.toISOString())
    .all<{ r2_key: string }>();
  const keys = results.map((row) => row.r2_key);
  for (let i = 0; i < keys.length; i += SWEEP_PAGE) {
    await bucket.delete(keys.slice(i, i + SWEEP_PAGE));
  }
  return keys.length;
}

async function deleteOrphanObjects({ db, bucket }: Store, cutoff: Date): Promise<number> {
  let removed = 0;
  let cursor: string | undefined;
  do {
    const page = await bucket.list({ prefix: BLOB_PREFIX, limit: SWEEP_PAGE, cursor });
    const old = page.objects.filter((object) => object.uploaded < cutoff).map((o) => o.key);
    if (old.length > 0) {
      const { results } = await db
        .prepare("SELECT r2_key FROM blobs WHERE r2_key IN (SELECT value FROM json_each(?1))")
        .bind(JSON.stringify(old))
        .all<{ r2_key: string }>();
      const known = new Set(results.map((row) => row.r2_key));
      const orphans = old.filter((key) => !known.has(key));
      if (orphans.length > 0) await bucket.delete(orphans);
      removed += orphans.length;
    }
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return removed;
}
