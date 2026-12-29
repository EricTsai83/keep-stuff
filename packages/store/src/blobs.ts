import { InvalidInput, LIMITS, toHex } from "@keepstuff/core";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import { inBucket } from "./bucket.ts";
import { all, batch, first, type Statement } from "./database.ts";
import { now, StoreFault } from "./state.ts";
import {
  cleanupBatch,
  confirmCleanup,
  isLatestCleanup,
  type rebuildBatch,
  startCleanup,
} from "./system-state.ts";

export const BLOB_PREFIX = "blobs/";

/** Uploads and unreferenced files younger than this are never cleaned up. */
const GRACE_MS = 24 * 60 * 60 * 1000;
const PAGE = 1000;

/** Files the caller has to upload: unknown ones, and known ones whose bytes were lost. */
export const findMissingBlobs = Effect.fn("findMissingBlobs")(function* (
  hashes: readonly string[],
) {
  const rows = yield* all<{ sha256: string }>(
    `SELECT DISTINCT wanted.value AS sha256 FROM json_each(?1) AS wanted
     WHERE NOT EXISTS (SELECT 1 FROM blobs b
                       WHERE b.sha256 = wanted.value AND b.missing_since IS NULL)`,
    JSON.stringify(hashes),
  );
  return rows.map((row) => row.sha256);
});

/**
 * Stores one file. Each upload gets its own key, so cleaning up an old copy can never remove a
 * copy that was just uploaded again.
 */
export const putBlob = Effect.fn("putBlob")(function* (
  sha256: string,
  body: ReadableStream,
  size: number,
) {
  if (size > LIMITS.fileBytes) {
    const message = `A file can hold at most ${LIMITS.fileBytes} bytes`;
    return yield* new InvalidInput({ message });
  }
  const mismatch = () =>
    new InvalidInput({ message: "The uploaded bytes do not match their SHA-256" });
  if (yield* isStored(sha256)) {
    if ((yield* hashOfStream(body)) !== sha256) return yield* mismatch();
    return;
  }
  const key = `${BLOB_PREFIX}${sha256}/${crypto.randomUUID()}`;
  yield* inBucket((bucket) => bucket.put(key, body, { sha256 })).pipe(
    // R2 reports a failed integrity check as error 10037.
    Effect.catchIf((error) => error.message.includes("(10037)"), mismatch),
  );
  yield* batch([
    // A row whose bytes were lost moves to the new copy, which repairs every version using it.
    // Any other row means that a simultaneous upload was faster. This copy then stays until the
    // daily cleanup: a rebuild may just have begun to use it, so it must not be removed here.
    [
      `INSERT INTO blobs (sha256, r2_key, size, created_at) VALUES (?1, ?2, ?3, ?4)
       ON CONFLICT (sha256) DO UPDATE
         SET r2_key = excluded.r2_key, created_at = excluded.created_at, missing_since = NULL
         WHERE missing_since IS NOT NULL`,
      sha256,
      key,
      size,
      yield* now,
    ],
    // The journal names the lost copy, so those versions have to be written to it again.
    [
      `UPDATE versions SET journaled_at = NULL
       WHERE (item_id, version) IN (SELECT item_id, version FROM version_files WHERE sha256 = ?1)
         AND EXISTS (SELECT 1 FROM blobs WHERE sha256 = ?1 AND r2_key = ?2)`,
      sha256,
      key,
    ],
  ]);
});

const isStored = (sha256: string) =>
  Effect.map(
    first("SELECT 1 FROM blobs WHERE sha256 = ?1 AND missing_since IS NULL", sha256),
    (row) => row !== null,
  );

const hashOfStream = (body: ReadableStream) =>
  Effect.promise(async () => {
    const digest = new crypto.DigestStream("SHA-256");
    await body.pipeTo(digest);
    return toHex(await digest.digest);
  });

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

type Recording = Effect.Effect<
  unknown,
  Effect.Error<ReturnType<typeof cleanupBatch | typeof rebuildBatch>>,
  Effect.Services<ReturnType<typeof batch>>
>;

/**
 * Compares a page of stored files with D1 and records which files are lost. Both sides are read
 * in key order, so one listing and one query cover the same range. With `record`, a rebuild or a
 * cleanup records nothing once it is over, because a later one may have listed the files since.
 */
export const compareBlobs = Effect.fn("compareBlobs")(function* (
  after: string,
  createdBefore: string,
  record: (statements: readonly Statement[]) => Recording = batch,
) {
  const page = yield* inBucket((bucket) =>
    bucket.list({ prefix: BLOB_PREFIX, limit: PAGE, ...(after && { startAfter: after }) }),
  );
  const lastListed = page.truncated ? page.objects.at(-1)?.key : null;
  if (lastListed === undefined) {
    return yield* new StoreFault({
      message: "R2 returned an empty page that is not the last one",
    });
  }
  const rows = yield* all<BlobRow>(
    `SELECT sha256, r2_key, created_at, missing_since FROM blobs
     WHERE r2_key > ?1 AND (?2 IS NULL OR r2_key <= ?2) ORDER BY r2_key LIMIT ${PAGE}`,
    after,
    lastListed,
  );
  // Where many files are lost, a full page of rows ends before the listing does.
  const next = rows.length === PAGE ? (rows.at(-1)?.r2_key ?? null) : lastListed;
  const objects = page.objects.filter(({ key }) => next === null || key <= next);
  const stored = new Set(objects.map((object) => object.key));
  const known = new Set(rows.map((row) => row.r2_key));
  // A newer row may belong to a file that was uploaded after the listing.
  const absent = rows.filter((row) => !stored.has(row.r2_key) && row.created_at < createdBefore);
  const copies = yield* findCopies(absent, objects, [after, next ?? ""], createdBefore);
  const lost = absent.filter((row) => !copies.has(row.sha256));
  const found = rows.filter((row) => stored.has(row.r2_key) && row.missing_since !== null);

  const mark = (changed: BlobRow[], since: string | null): Statement => [
    `UPDATE blobs SET missing_since = ?2
     WHERE r2_key IN (SELECT value FROM json_each(?1))`,
    JSON.stringify(changed.map((row) => row.r2_key)),
    since,
  ];
  const newlyLost = lost.filter((row) => row.missing_since === null);
  if (newlyLost.length + found.length + copies.size > 0) {
    const moved = JSON.stringify(
      absent.map((row) => [row.sha256, copies.get(row.sha256), row.r2_key]).filter(([, to]) => to),
    );
    yield* record([
      mark(newlyLost, yield* now),
      mark(found, null),
      // An upload may have repaired the file since, and then it stays where that one put it.
      [
        `UPDATE blobs SET r2_key = moved.value ->> 1, missing_since = NULL
         FROM json_each(?1) AS moved
         WHERE sha256 = moved.value ->> 0 AND r2_key = moved.value ->> 2`,
        moved,
      ],
      // The journal may still name the absent copy, so those versions are written to it again.
      [
        `UPDATE versions SET journaled_at = NULL WHERE (item_id, version) IN (
           SELECT f.item_id, f.version FROM json_each(?1) AS moved
           JOIN version_files f ON f.sha256 = moved.value ->> 0)`,
        moved,
      ],
    ]);
  }
  const adopted = new Set(copies.values());
  const orphans = objects.filter(({ key }) => !known.has(key) && !adopted.has(key));
  const compared: BlobPage = { orphans, lost, checked: rows.length, next };
  return compared;
});

const hashOf = (key: string) => key.split("/")[1];

/**
 * Finds another copy of files that are not where D1 says. A repaired file has a new location,
 * which D1 forgets when it is rewound. Returns the locations by hash.
 */
const findCopies = Effect.fn("findCopies")(function* (
  absent: BlobRow[],
  listed: R2Object[],
  pageEnds: string[],
  uploadedBefore: string,
) {
  const copies = new Map<string, string>();
  if (absent.length === 0) return copies;
  // The caller decides from when on a copy may still belong to an upload that is under way.
  const settled = (objects: R2Object[]) =>
    objects.filter(({ uploaded }) => uploaded.toISOString() < uploadedBefore);
  const nearby = new Map(settled(listed).map(({ key }) => [hashOf(key), key]));
  for (const { sha256 } of absent) {
    let copy = nearby.get(sha256);
    // Copies of a file are neighbours, so only the ends of a page can separate them.
    if (!copy && pageEnds.some((key) => hashOf(key) === sha256)) {
      const { objects } = yield* inBucket((bucket) =>
        bucket.list({ prefix: `${BLOB_PREFIX}${sha256}/` }),
      );
      copy = settled(objects)[0]?.key;
    }
    if (copy) copies.set(sha256, copy);
  }
  return copies;
});

/**
 * Removes files no version or draft uses, then R2 objects D1 does not know about. Without `erase`,
 * only finds out which files are lost.
 */
export const sweepBlobs = Effect.fn("sweepBlobs")(function* (
  at?: number,
  partOf?: string,
  erase = true,
) {
  const cleanup = partOf ?? crypto.randomUUID();
  if (!partOf) yield* startCleanup(cleanup);
  const cutoff = new Date((at ?? (yield* Clock.currentTimeMillis)) - GRACE_MS);
  let removed = erase ? yield* deleteUnreferencedBlobs(cutoff, cleanup) : 0;
  let lost = 0;
  let after: string | null = "";
  while (after !== null) {
    const page: BlobPage = yield* compareBlobs(after, cutoff.toISOString(), (statements) =>
      cleanupBatch(cleanup, statements),
    );
    const orphans = erase ? page.orphans.filter(({ uploaded }) => uploaded < cutoff) : [];
    const old: string[] = yield* withoutLastCopies(orphans.map(({ key }) => key));
    if (old.length > 0) {
      yield* confirmCleanup(cleanup);
      yield* inBucket((bucket) => bucket.delete(old));
    }
    removed += old.length;
    lost += page.lost.length;
    after = page.next;
  }
  return { removed, lost };
});

/**
 * Leaves out copies of files that D1 needs but that are not where it says, whatever the reason.
 * The comparison adopts such a copy only once the row is old enough, and on the row's own page. A
 * rebuild may also have adopted one since the comparison, and then D1 names that very copy.
 */
const withoutLastCopies = Effect.fn("withoutLastCopies")(function* (keys: string[]) {
  if (keys.length === 0) return keys;
  const rows = yield* all<{ sha256: string; r2_key: string }>(
    `SELECT sha256, r2_key FROM blobs WHERE sha256 IN (SELECT value FROM json_each(?1))`,
    JSON.stringify([...new Set(keys.map(hashOf))]),
  );
  const inUse = new Set(rows.map((row) => row.r2_key));
  const needed = new Set<string | undefined>();
  yield* Effect.forEach(
    rows,
    ({ sha256, r2_key }) =>
      Effect.map(
        inBucket((bucket) => bucket.head(r2_key)),
        (object) => {
          if (!object) needed.add(sha256);
        },
      ),
    { concurrency: "unbounded", discard: true },
  );
  return keys.filter((key) => !inUse.has(key) && !needed.has(hashOf(key)));
});

const deleteUnreferencedBlobs = Effect.fn("deleteUnreferencedBlobs")(function* (
  cutoff: Date,
  cleanup: string,
) {
  // The row goes first. A publish racing with this fails on its foreign key and uploads again.
  const rows = yield* all<{ r2_key: string }>(
    `DELETE FROM blobs
     WHERE created_at < ?1 AND ${isLatestCleanup("?2")}
       AND NOT EXISTS (SELECT 1 FROM version_files f WHERE f.sha256 = blobs.sha256)
       AND NOT EXISTS (SELECT 1 FROM draft_files f WHERE f.sha256 = blobs.sha256)
     RETURNING r2_key`,
    cutoff.toISOString(),
    cleanup,
  );
  const keys = rows.map((row) => row.r2_key);
  for (let i = 0; i < keys.length; i += PAGE) {
    yield* confirmCleanup(cleanup);
    yield* inBucket((bucket) => bucket.delete(keys.slice(i, i + PAGE)));
  }
  return keys.length;
});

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
