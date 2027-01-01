import { InvalidInput, toHex, Unavailable } from "@keepstuff/core";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { inBucket } from "./bucket.ts";
import { Flag, KeyRow, Sha256Row, TextOrNull } from "./columns.ts";
import { all, batch, first, join, listOf, quoted, raw, run, type Sql, sql } from "./database.ts";
import { BLOBS, GUEST_BLOBS, isOwners, usable } from "./files.ts";
import { now, OWNER, StoreFault } from "./state.ts";
import {
  cleanupBatch,
  confirmCleanup,
  GUEST_CLEANUP_RUN,
  isLatestCleanup,
  type rebuildBatch,
  startCleanup,
} from "./system-state.ts";
import { CurrentTerms } from "./terms.ts";

/** Uploads and unreferenced files younger than this are never cleaned up. */
const GRACE_MS = 24 * 60 * 60 * 1000;
const PAGE = 1000;

/** Files the caller has to upload: unknown ones, and known ones whose bytes were lost. */
export const findMissingBlobs = Effect.fn("findMissingBlobs")(function* (
  hashes: readonly string[],
) {
  const terms = yield* CurrentTerms;
  const { isTrial, filesPerVersion } = terms;
  // Said before the first upload, which would count.
  if (isTrial && hashes.length > filesPerVersion) {
    const message = `A version can hold at most ${filesPerVersion} files`;
    return yield* new InvalidInput({ message, details: { limit: "files" } });
  }
  const rows = yield* all(
    Sha256Row,
    sql`SELECT DISTINCT wanted.value AS sha256 FROM json_each(${JSON.stringify(hashes)}) AS wanted
     WHERE NOT EXISTS (SELECT 1 FROM blobs b
                       WHERE b.sha256 = wanted.value AND b.missing_since IS NULL
                         AND ${usable(terms)})`,
  );
  return rows.map((row) => row.sha256);
});

/** Refuses a file that is too large, before anything is done with it. */
export const requireFileSize = Effect.fn("requireFileSize")(function* (size: number) {
  const { fileBytes, isTrial } = yield* CurrentTerms;
  if (size <= fileBytes) return;
  const message = `A file can hold at most ${fileBytes} bytes`;
  return yield* new InvalidInput({ message, ...(isTrial && { details: { limit: "bytes" } }) });
});

const KnownBlobRow = Schema.Struct({ isOwners: Flag, isMissing: Flag });

/**
 * Stores one file. Each upload gets its own key, so cleaning up an old copy can never remove a
 * copy that was just uploaded again.
 */
export const putBlob = Effect.fn("putBlob")(function* (
  sha256: string,
  body: ReadableStream,
  size: number,
) {
  const { guest } = yield* CurrentTerms;
  yield* requireFileSize(size);
  const mismatch = () =>
    new InvalidInput({ message: "The uploaded bytes do not match their SHA-256" });
  const known = yield* first(
    KnownBlobRow,

    sql`SELECT ${isOwners("r2_key")} AS isOwners, missing_since IS NOT NULL AS isMissing
     FROM blobs WHERE sha256 = ${sha256}`,
  );
  // What only guests have goes with them, so the owner needs a copy of it.
  if (known && !known.isMissing && (guest !== null || known.isOwners)) {
    if ((yield* hashOfStream(body)) !== sha256) return yield* mismatch();
    return guest === null ? undefined : yield* claim(guest, sha256);
  }
  // If the owner's copy was lost, one from a guest repairs it.
  const folder = guest === null || known?.isOwners ? BLOBS : GUEST_BLOBS;
  const key = `${folder}${sha256}/${crypto.randomUUID()}`;
  yield* inBucket((bucket) => bucket.put(key, body, { sha256 })).pipe(
    // R2 reports a failed integrity check as error 10037.
    Effect.catchIf((error) => error.message.includes("(10037)"), mismatch),
  );
  const store = batch([
    // A row whose bytes were lost moves to the new copy, which repairs every version using it. So
    // does one of the guests when the owner has the file as well, and never the other way round.
    // Any other row means that a simultaneous upload was faster. This copy then stays until the
    // daily cleanup: a rebuild may just have begun to use it, so it must not be removed here.
    sql`INSERT INTO blobs (sha256, r2_key, size, created_at)
       VALUES (${sha256}, ${key}, ${size}, ${yield* now})
       ON CONFLICT (sha256) DO UPDATE
         SET r2_key = excluded.r2_key, created_at = excluded.created_at, missing_since = NULL
         WHERE CASE WHEN ${isOwners("excluded.r2_key")}
               THEN missing_since IS NOT NULL OR NOT ${isOwners("blobs.r2_key")}
               ELSE missing_since IS NOT NULL AND NOT ${isOwners("blobs.r2_key")} END`,
    // The journal names the lost copy, so those versions have to be written to it again.
    sql`UPDATE versions SET journaled_at = NULL
       WHERE (item_id, version) IN (SELECT item_id, version FROM version_files
                                    WHERE sha256 = ${sha256})
         AND EXISTS (SELECT 1 FROM blobs WHERE sha256 = ${sha256} AND r2_key = ${key})`,
    ...(guest === null ? [] : [claimOf(guest, sha256, yield* now)]),
  ]);
  if (folder === BLOBS) return yield* store;
  // No rebuild ever uses a copy of a guest, so one that came second can go at once.
  const removeUnused = Effect.gen(function* () {
    const row = yield* first(KeyRow, sql`SELECT r2_key AS key FROM blobs WHERE sha256 = ${sha256}`);
    if (row?.key !== key) yield* inBucket((bucket) => bucket.delete(key));
  });
  // The trial may have ended during the upload, and nothing of it may stay. If this fails as well,
  // the clean-up finds the file.
  yield* Effect.tapError(store, () => Effect.ignore(removeUnused));
  yield* removeUnused;
});

/** Nothing happens if the file is gone, and it fails if the guest is. */
const claimOf = (
  guest: string,
  sha256: string,
  time: string,
) => sql`INSERT INTO guest_files (workspace_id, sha256, claimed_at)
   SELECT ${guest}, sha256, ${time} FROM blobs WHERE sha256 = ${sha256} AND missing_since IS NULL
   ON CONFLICT DO UPDATE SET claimed_at = excluded.claimed_at`;

/** Whoever has the bytes of a file may use it, unless it was cleaned up just now. */
const claim = Effect.fnUntraced(function* (guest: string, sha256: string) {
  if ((yield* run(claimOf(guest, sha256, yield* now))) > 0) return;
  return yield* new Unavailable({ message: "The file could not be stored. Try again" });
});

const hashOfStream = (body: ReadableStream) =>
  Effect.promise(async () => {
    const digest = new crypto.DigestStream("SHA-256");
    await body.pipeTo(digest);
    return toHex(await digest.digest);
  });

const BlobRow = Schema.Struct({
  sha256: Schema.String,
  r2_key: Schema.String,
  created_at: Schema.String,
  missing_since: TextOrNull,
});
type BlobRow = typeof BlobRow.Type;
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
 * Those of the owner and those of the guests are never compared together.
 */
export const compareBlobs = Effect.fn("compareBlobs")(function* (
  after: string,
  createdBefore: string,
  record: (statements: readonly Sql[]) => Recording = batch,
  folder: typeof BLOBS | typeof GUEST_BLOBS = BLOBS,
) {
  const page = yield* inBucket((bucket) =>
    bucket.list({ prefix: folder, limit: PAGE, ...(after && { startAfter: after }) }),
  );
  const lastListed = page.truncated ? page.objects.at(-1)?.key : null;
  if (lastListed === undefined) {
    return yield* new StoreFault({
      message: "R2 returned an empty page that is not the last one",
    });
  }
  const rows = yield* all(
    BlobRow,

    sql`SELECT sha256, r2_key, created_at, missing_since FROM blobs
     WHERE r2_key > ${after} AND (${lastListed} IS NULL OR r2_key <= ${lastListed})
       AND r2_key GLOB ${`${folder}*`}
     ORDER BY r2_key LIMIT ${PAGE}`,
  );
  // Where many files are lost, a full page of rows ends before the listing does.
  const next = rows.length === PAGE ? (rows.at(-1)?.r2_key ?? null) : lastListed;
  const objects = page.objects.filter(({ key }) => next === null || key <= next);
  const stored = new Set(objects.map((object) => object.key));
  const known = new Set(rows.map((row) => row.r2_key));
  // A newer row may belong to a file that was uploaded after the listing.
  const absent = rows.filter((row) => !stored.has(row.r2_key) && row.created_at < createdBefore);
  const copies = yield* findCopies(absent, objects, [after, next ?? ""], createdBefore, folder);
  const lost = absent.filter((row) => !copies.has(row.sha256));
  const found = rows.filter((row) => stored.has(row.r2_key) && row.missing_since !== null);

  const mark = (
    changed: BlobRow[],
    since: string | null,
  ) => sql`UPDATE blobs SET missing_since = ${since}
     WHERE r2_key IN ${listOf(changed.map((row) => row.r2_key))}`;
  const newlyLost = lost.filter((row) => row.missing_since === null);
  if (newlyLost.length + found.length + copies.size > 0) {
    const moved = JSON.stringify(
      absent.map((row) => [row.sha256, copies.get(row.sha256), row.r2_key]).filter(([, to]) => to),
    );
    yield* record([
      mark(newlyLost, yield* now),
      mark(found, null),
      // An upload may have repaired the file since, and then it stays where that one put it.
      sql`UPDATE blobs SET r2_key = moved.value ->> 1, missing_since = NULL
         FROM json_each(${moved}) AS moved
         WHERE sha256 = moved.value ->> 0 AND r2_key = moved.value ->> 2`,
      // The journal may still name the absent copy, so those versions are written to it again.
      sql`UPDATE versions SET journaled_at = NULL WHERE (item_id, version) IN (
           SELECT f.item_id, f.version FROM json_each(${moved}) AS moved
           JOIN version_files f ON f.sha256 = moved.value ->> 0)`,
    ]);
  }
  const adopted = new Set(copies.values());
  const orphans = objects.filter(({ key }) => !known.has(key) && !adopted.has(key));
  const compared: BlobPage = { orphans, lost, checked: rows.length, next };
  return compared;
});

const hashOf = (key: string) => key.split("/")[1] ?? "";

/**
 * Finds another copy of files that are not where D1 says. A repaired file has a new location,
 * which D1 forgets when it is rewound. Returns the locations by hash.
 */
const findCopies = Effect.fn("findCopies")(function* (
  absent: BlobRow[],
  listed: R2Object[],
  pageEnds: string[],
  uploadedBefore: string,
  folder: string,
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
        bucket.list({ prefix: `${folder}${sha256}/` }),
      );
      copy = settled(objects)[0]?.key;
    }
    // The owner had the file as well, and D1 has forgotten that the guests used that copy.
    if (!copy && folder === GUEST_BLOBS) {
      const { objects } = yield* inBucket((bucket) =>
        bucket.list({ prefix: `${BLOBS}${sha256}/` }),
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

const PlaceRow = Schema.Struct({ sha256: Schema.String, r2_key: Schema.String });

/**
 * Leaves out copies of files that D1 needs but that are not where it says, whatever the reason.
 * The comparison adopts such a copy only once the row is old enough, and on the row's own page. A
 * rebuild may also have adopted one since the comparison, and then D1 names that very copy.
 */
const withoutLastCopies = Effect.fn("withoutLastCopies")(function* (keys: string[]) {
  if (keys.length === 0) return keys;
  const rows = yield* all(
    PlaceRow,

    sql`SELECT sha256, r2_key FROM blobs WHERE sha256 IN ${listOf([...new Set(keys.map(hashOf))])}`,
  );
  const inUse = new Set(rows.map((row) => row.r2_key));
  const needed = new Set<string>();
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

const IS_UNUSED = join(
  ["guest_files", "version_files", "draft_files"].map(
    (table) => sql`NOT EXISTS (SELECT 1 FROM ${raw(table)} f WHERE f.sha256 = blobs.sha256)`,
  ),
  " AND ",
);

const RemovedRow = Schema.Struct({ r2_key: Schema.String });

const deleteUnreferencedBlobs = Effect.fn("deleteUnreferencedBlobs")(function* (
  cutoff: Date,
  cleanup: string,
) {
  // The row goes first. A publish racing with this fails on its foreign key and uploads again.
  const rows = yield* all(
    RemovedRow,

    sql`DELETE FROM blobs
     WHERE created_at < ${cutoff.toISOString()} AND ${isLatestCleanup(cleanup)}
       AND ${isOwners("r2_key")}
       AND ${IS_UNUSED}
     RETURNING r2_key`,
  );
  const keys = rows.map((row) => row.r2_key);
  for (let i = 0; i < keys.length; i += PAGE) {
    yield* confirmCleanup(cleanup);
    yield* inBucket((bucket) => bucket.delete(keys.slice(i, i + PAGE)));
  }
  return keys.length;
});

/**
 * Lets go of what members uploaded and no longer use, such as the files of a draft that was replaced.
 * A trial keeps all of it until its end, which is not far.
 */
export const releaseUnusedFiles = Effect.fn("releaseUnusedFiles")(function* (cleanup: string) {
  const cutoff = new Date((yield* Clock.currentTimeMillis) - GRACE_MS).toISOString();
  const isUsedIn = (table: string) => sql`EXISTS (
    SELECT 1 FROM ${raw(table)} f JOIN items i ON i.id = f.item_id
    WHERE f.sha256 = guest_files.sha256 AND i.workspace_id = guest_files.workspace_id)`;
  yield* run(
    sql`DELETE FROM guest_files
     WHERE claimed_at < ${cutoff}
       AND workspace_id IN (SELECT workspace_id FROM guests WHERE role = 'member')
       AND NOT ${isUsedIn("version_files")} AND NOT ${isUsedIn("draft_files")}
       AND ${isLatestCleanup(cleanup, GUEST_CLEANUP_RUN)}`,
  );
});

/** An object that D1 does not know after this time is from an upload of a guest that failed. */
const GUEST_GRACE_MS = 10 * 60 * 1000;

/**
 * Removes the files that no guest has any more. Never touches a file of the owner. As part of a
 * `cleanup`, it stops when D1 is restored, because such a file may then be needed again.
 */
export const removeUnusedGuestBlobs = Effect.fn("removeUnusedGuestBlobs")(function* (
  cleanup?: string,
) {
  // The row goes first. Whoever is about to use such a file finds it gone, and uploads it again.
  const rows = yield* all(
    KeyRow,

    sql`DELETE FROM blobs WHERE r2_key GLOB ${quoted(`${GUEST_BLOBS}*`)} AND ${IS_UNUSED}
       AND (${cleanup ?? null} IS NULL OR ${isLatestCleanup(cleanup ?? "", GUEST_CLEANUP_RUN)})
     RETURNING r2_key AS key`,
  );
  const unused = rows.map(({ key }) => key);
  for (let i = 0; i < unused.length; i += PAGE) {
    if (cleanup) yield* confirmCleanup(cleanup, GUEST_CLEANUP_RUN);
    yield* inBucket((bucket) => bucket.delete(unused.slice(i, i + PAGE)));
  }
  return unused.length;
});

/**
 * Finds lost files of guests again. With `erase`, also removes the objects that D1 does not know,
 * which is only right while D1 can be trusted.
 */
export const sweepGuestBlobs = Effect.fn("sweepGuestBlobs")(function* (
  cleanup: string,
  erase: boolean,
) {
  let removed = 0;
  const cutoff = new Date((yield* Clock.currentTimeMillis) - GUEST_GRACE_MS);
  // Starts behind the files of the owner, which may be many.
  let after: string | null = GUEST_BLOBS;
  while (after !== null) {
    const page: BlobPage = yield* compareBlobs(
      after,
      cutoff.toISOString(),
      (statements) => cleanupBatch(cleanup, statements, GUEST_CLEANUP_RUN),
      GUEST_BLOBS,
    );
    const old = erase ? page.orphans.filter(({ uploaded }) => uploaded < cutoff) : [];
    const orphans: string[] = yield* withoutLastCopies(old.map(({ key }) => key));
    if (orphans.length > 0) {
      yield* confirmCleanup(cleanup, GUEST_CLEANUP_RUN);
      yield* inBucket((bucket) => bucket.delete(orphans));
    }
    removed += orphans.length;
    after = page.next;
  }
  return removed;
});

/** Pairs lost files of the owner with the live items that need them, for a version or a draft. */
export const DAMAGED_ITEMS = join(
  ["version_files", "draft_files"].map(
    (table) => sql`
      SELECT b.sha256, f.item_id FROM blobs b
      JOIN ${raw(table)} f ON f.sha256 = b.sha256
      JOIN items i ON i.id = f.item_id
      WHERE b.missing_since IS NOT NULL AND i.deleted_at IS NULL
        AND i.workspace_id = ${OWNER}`,
  ),
  " UNION ",
);
