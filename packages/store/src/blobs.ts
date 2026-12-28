import { AppError, LIMITS } from "@keepstuff/core";
import { now, type Store } from "./store.ts";

export const BLOB_PREFIX = "blobs/";

/** Uploads and unreferenced files younger than this are never cleaned up. */
const GRACE_MS = 24 * 60 * 60 * 1000;
const PAGE = 1000;

/** Files the caller has to upload: unknown ones, and known ones whose bytes were lost. */
export async function findMissingBlobs({ db }: Store, hashes: string[]): Promise<string[]> {
  const { results } = await db
    .prepare(
      `SELECT DISTINCT wanted.value AS sha256 FROM json_each(?1) AS wanted
       WHERE NOT EXISTS (SELECT 1 FROM blobs b
                         WHERE b.sha256 = wanted.value AND b.missing_since IS NULL)`,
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
  const [stored] = await db.batch([
    // A row whose bytes were lost moves to the new copy, which repairs every version using it.
    db
      .prepare(
        `INSERT INTO blobs (sha256, r2_key, size, created_at) VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT (sha256) DO UPDATE
           SET r2_key = excluded.r2_key, created_at = excluded.created_at, missing_since = NULL
           WHERE missing_since IS NOT NULL`,
      )
      .bind(sha256, key, size, now()),
    // The journal names the lost copy, so those versions have to be written to it again.
    db
      .prepare(
        `UPDATE versions SET journaled_at = NULL
         WHERE (item_id, version) IN (SELECT item_id, version FROM version_files WHERE sha256 = ?1)
           AND EXISTS (SELECT 1 FROM blobs WHERE sha256 = ?1 AND r2_key = ?2)`,
      )
      .bind(sha256, key),
  ]);
  if (stored?.meta.changes === 0) await bucket.delete(key);
}

/** R2 reports a failed integrity check as error 10037. */
function isChecksumMismatch(error: unknown): boolean {
  return error instanceof Error && error.message.includes("(10037)");
}

type BlobRow = { sha256: string; r2_key: string; created_at: string; missing_since: string | null };
export type BlobPage = {
  /** Stored files that no row in D1 points to. */
  orphans: R2Object[];
  /** Rows whose file is gone. */
  lost: BlobRow[];
  /** How many rows were checked. */
  checked: number;
  /** Where the next page starts, or null after the last one. */
  next: string | null;
};

/**
 * Compares a page of stored files with D1 and records which files are lost. Both sides are read
 * in key order, so one listing and one query cover the same range.
 */
export async function compareBlobs(
  { db, bucket }: Store,
  after: string,
  createdBefore: string,
): Promise<BlobPage> {
  const page = await bucket.list({
    prefix: BLOB_PREFIX,
    limit: PAGE,
    ...(after && { startAfter: after }),
  });
  const lastListed = page.truncated ? page.objects.at(-1)?.key : null;
  if (lastListed === undefined) {
    throw new Error("R2 returned an empty page that is not the last one");
  }
  const { results: rows } = await db
    .prepare(
      `SELECT sha256, r2_key, created_at, missing_since FROM blobs
       WHERE r2_key > ?1 AND (?2 IS NULL OR r2_key <= ?2) ORDER BY r2_key LIMIT ${PAGE}`,
    )
    .bind(after, lastListed)
    .all<BlobRow>();
  // Where many files are lost, a full page of rows ends before the listing does.
  const next = rows.length === PAGE ? (rows.at(-1)?.r2_key ?? null) : lastListed;
  const objects = page.objects.filter(({ key }) => next === null || key <= next);
  const stored = new Set(objects.map((object) => object.key));
  const known = new Set(rows.map((row) => row.r2_key));
  // A newer row may belong to a file that was uploaded after the listing.
  const absent = rows.filter((row) => !stored.has(row.r2_key) && row.created_at < createdBefore);
  const copies = await findCopies(bucket, absent, objects, [after, next ?? ""], createdBefore);
  const lost = absent.filter((row) => !copies.has(row.sha256));
  const found = rows.filter((row) => stored.has(row.r2_key) && row.missing_since !== null);

  const mark = (changed: BlobRow[], since: string | null) =>
    db
      .prepare(
        `UPDATE blobs SET missing_since = ?2
         WHERE r2_key IN (SELECT value FROM json_each(?1))`,
      )
      .bind(JSON.stringify(changed.map((row) => row.r2_key)), since);
  const newlyLost = lost.filter((row) => row.missing_since === null);
  if (newlyLost.length + found.length + copies.size > 0) {
    const moved = JSON.stringify([...copies]);
    await db.batch([
      mark(newlyLost, now()),
      mark(found, null),
      db
        .prepare(
          `UPDATE blobs SET r2_key = moved.value ->> 1, missing_since = NULL
           FROM json_each(?1) AS moved WHERE sha256 = moved.value ->> 0`,
        )
        .bind(moved),
      // The journal may still name the absent copy, so those versions are written to it again.
      db
        .prepare(
          `UPDATE versions SET journaled_at = NULL WHERE (item_id, version) IN (
             SELECT f.item_id, f.version FROM json_each(?1) AS moved
             JOIN version_files f ON f.sha256 = moved.value ->> 0)`,
        )
        .bind(moved),
    ]);
  }
  const adopted = new Set(copies.values());
  const orphans = objects.filter(({ key }) => !known.has(key) && !adopted.has(key));
  return { orphans, lost, checked: rows.length, next };
}

const hashOf = (key: string) => key.split("/")[1];

/**
 * Finds another copy of files that are not where D1 says. A repaired file has a new location,
 * which D1 forgets when it is rewound. Returns the locations by hash.
 */
async function findCopies(
  bucket: R2Bucket,
  absent: BlobRow[],
  listed: R2Object[],
  pageEnds: string[],
  uploadedBefore: string,
): Promise<Map<string, string>> {
  if (absent.length === 0) return new Map();
  // An upload that is still under way removes its copy again if D1 does not need it.
  const settled = (objects: R2Object[]) =>
    objects.filter(({ uploaded }) => uploaded.toISOString() < uploadedBefore);
  const nearby = new Map(settled(listed).map(({ key }) => [hashOf(key), key]));
  const copies = new Map<string, string>();
  for (const { sha256 } of absent) {
    let copy = nearby.get(sha256);
    // Copies of a file are neighbours, so only the ends of a page can separate them.
    if (!copy && pageEnds.some((key) => hashOf(key) === sha256)) {
      const { objects } = await bucket.list({ prefix: `${BLOB_PREFIX}${sha256}/` });
      copy = settled(objects)[0]?.key;
    }
    if (copy) copies.set(sha256, copy);
  }
  return copies;
}

/** Removes files no version or draft uses, then R2 objects D1 does not know about. */
export async function sweepBlobs(
  store: Store,
  at = Date.now(),
  /** Runs before every deletion, and throws if D1 is no longer the one that was asked. */
  confirm: () => Promise<void> = async () => {},
): Promise<{ removed: number; lost: number }> {
  const cutoff = new Date(at - GRACE_MS);
  let removed = await deleteUnreferencedBlobs(store, cutoff, confirm);
  let lost = 0;
  let after: string | null = "";
  while (after !== null) {
    const page: BlobPage = await compareBlobs(store, after, cutoff.toISOString());
    const old = await withoutLastCopies(
      store,
      page.orphans.filter((object) => object.uploaded < cutoff).map((object) => object.key),
    );
    if (old.length > 0) {
      await confirm();
      await store.bucket.delete(old);
    }
    removed += old.length;
    lost += page.lost.length;
    after = page.next;
  }
  return { removed, lost };
}

/**
 * Leaves out copies of files that D1 needs but that are not where it says, whatever the reason.
 * The comparison adopts such a copy only once the row is old enough, and on the row's own page.
 */
async function withoutLastCopies({ db, bucket }: Store, keys: string[]): Promise<string[]> {
  if (keys.length === 0) return keys;
  const { results: rows } = await db
    .prepare(`SELECT sha256, r2_key FROM blobs WHERE sha256 IN (SELECT value FROM json_each(?1))`)
    .bind(JSON.stringify([...new Set(keys.map(hashOf))]))
    .all<{ sha256: string; r2_key: string }>();
  const needed = new Set<string | undefined>();
  await Promise.all(
    rows.map(async ({ sha256, r2_key }) => {
      if (!(await bucket.head(r2_key))) needed.add(sha256);
    }),
  );
  return keys.filter((key) => !needed.has(hashOf(key)));
}

async function deleteUnreferencedBlobs(
  { db, bucket }: Store,
  cutoff: Date,
  confirm: () => Promise<void>,
): Promise<number> {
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
  if (keys.length > 0) await confirm();
  for (let i = 0; i < keys.length; i += PAGE) await bucket.delete(keys.slice(i, i + PAGE));
  return keys.length;
}

/** Pairs lost files with the live items that need them, for a version or a draft. */
export const DAMAGED_ITEMS = ["version_files", "draft_files"]
  .map(
    (table) => `
      SELECT b.sha256, f.item_id FROM blobs b
      JOIN ${table} f ON f.sha256 = b.sha256
      JOIN items i ON i.id = f.item_id
      WHERE b.missing_since IS NOT NULL AND i.deleted_at IS NULL`,
  )
  .join(" UNION ");
