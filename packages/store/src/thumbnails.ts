import type { PreviewTarget } from "@keepstuff/core";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import { inBucket } from "./bucket.ts";
import { all, batch, first, run } from "./database.ts";
import { type Actor, now, OWNER, OWNER_WORKSPACE } from "./state.ts";

/**
 * Each item has one picture, which stands for it in a list: of its latest version, or of its draft
 * while nothing is published. The one before stays until the next one is there.
 *
 * Pictures can be taken again at any time. So nothing here is ever worth a rescue, and whatever does
 * not fit together is thrown away.
 */

/** Where the pictures are in the bucket: a folder for each item, and a new name for each picture. */
export const THUMBNAILS = "thumbnails/";
const keyOf = (itemId: string, name: string) => `${THUMBNAILS}${itemId}/${name}`;
/** What an address says about a picture, next to the item. */
export const thumbnailName = (key: string) => key.slice(key.lastIndexOf("/") + 1);

/** What there should be a picture of. */
export type ThumbnailJob = { readonly itemId: string } & Readonly<PreviewTarget>;

/** In the words of the database. */
const inWords = ({ type, number }: PreviewTarget) => `${type} ${number}`;
/** SQL that holds if the picture `t` is of something that was published. */
export const SHOWS_VERSION = "t.shows GLOB 'version *'";

/** A page that could not be pictured gets another chance, as the reason may have been an outage. */
const AGAIN_MS = 24 * 60 * 60 * 1000;
/** By then, whoever saved something has asked for its picture, and all attempts are over. */
const SETTLED_MS = 20 * 60 * 1000;

/** What an item still needs a picture of. `?1` is the time before which a failure is forgotten. */
const DUE = `
  SELECT * FROM (
    SELECT i.id AS itemId, i.workspace_id AS workspaceId,
           CASE WHEN i.latest_version > 0 THEN 'version' ELSE 'draft' END AS type,
           CASE WHEN i.latest_version > 0 THEN i.latest_version ELSE i.draft_revision END AS number,
           COALESCE(v.published_at, d.updated_at) AS since
    FROM items i
    LEFT JOIN versions v ON v.item_id = i.id AND v.version = i.latest_version
    LEFT JOIN drafts d ON d.item_id = i.id AND i.latest_version = 0
    WHERE i.deleted_at IS NULL
  ) w
  LEFT JOIN thumbnails t ON t.item_id = w.itemId
  WHERE w.since IS NOT NULL AND (t.item_id IS NULL OR t.tried <> w.type || ' ' || w.number
    OR (t.shows IS NOT t.tried AND t.tried_at < ?1))`;

type DueRow = ThumbnailJob & { workspaceId: string };

const forgottenAt = Effect.map(Clock.currentTimeMillis, (time) =>
  new Date(time - AGAIN_MS).toISOString(),
);

/**
 * Whether the picture is still needed, and whose it is: null for the owner. It may have been taken
 * already, or something newer may have been saved since it was asked for.
 */
export const findDueThumbnail = Effect.fn("findDueThumbnail")(function* (job: ThumbnailJob) {
  const row = yield* first<DueRow>(
    `${DUE} AND w.itemId = ?2 AND w.type = ?3 AND w.number = ?4`,
    yield* forgottenAt,
    job.itemId,
    job.type,
    job.number,
  );
  return row && { guest: row.workspaceId === OWNER_WORKSPACE ? null : row.workspaceId };
});

/** Those that nobody asked for, or whose request was lost. What the owner has comes first. */
export const listDueThumbnails = Effect.fn("listDueThumbnails")(function* (limit: number) {
  const settled = new Date((yield* Clock.currentTimeMillis) - SETTLED_MS).toISOString();
  const rows = yield* all<DueRow>(
    `${DUE} AND w.since < ?2
     ORDER BY w.workspaceId <> ${OWNER}, w.since DESC LIMIT ?3`,
    yield* forgottenAt,
    settled,
    limit,
  );
  return rows.map(({ itemId, type, number }): ThumbnailJob => ({ itemId, type, number }));
});

/** Keeps a picture, unless something newer was saved while it was taken. */
export const saveThumbnail = Effect.fn("saveThumbnail")(function* (
  job: ThumbnailJob,
  picture: ArrayBuffer,
) {
  const key = keyOf(job.itemId, `${crypto.randomUUID()}.webp`);
  yield* inBucket((bucket) =>
    bucket.put(key, picture, { httpMetadata: { contentType: "image/webp" } }),
  );
  const [before, saved] = yield* batch<{ key: string | null }>([
    ["SELECT r2_key AS key FROM thumbnails WHERE item_id = ?1", job.itemId],
    [
      `INSERT INTO thumbnails (item_id, shows, r2_key, tried, tried_at)
       SELECT itemId, type || ' ' || number, ?5, type || ' ' || number, ?6
       FROM (${DUE} AND w.itemId = ?2 AND w.type = ?3 AND w.number = ?4) WHERE true
       ON CONFLICT (item_id) DO UPDATE
         SET shows = excluded.shows, r2_key = excluded.r2_key, tried = excluded.tried,
             tried_at = excluded.tried_at
       RETURNING r2_key AS key`,
      yield* forgottenAt,
      job.itemId,
      job.type,
      job.number,
      key,
      yield* now,
    ],
  ]);
  const isSaved = !!saved?.length;
  const unused = isSaved ? before?.[0]?.key : key;
  // If this fails, the next sweep finds it.
  if (unused) yield* Effect.ignore(inBucket((bucket) => bucket.delete(unused)));
  return isSaved;
});

/** Lets a page go that cannot be pictured. A picture from before stays. */
export const giveUpThumbnail = Effect.fn("giveUpThumbnail")(function* (job: ThumbnailJob) {
  yield* run(
    `INSERT INTO thumbnails (item_id, tried, tried_at)
     SELECT id, ?2, ?3 FROM items WHERE id = ?1 AND deleted_at IS NULL
     ON CONFLICT (item_id) DO UPDATE SET tried = excluded.tried, tried_at = excluded.tried_at`,
    job.itemId,
    inWords(job),
    yield* now,
  );
});

/** How many pictures all guests together can have taken in a day, as the owner pays for them. */
export const GUEST_THUMBNAILS_PER_DAY = 100;
const GUEST_COUNT = "guest_thumbnails";

/** Counts one before it is taken. False if there were enough today, which ends at midnight UTC. */
export const spendGuestThumbnail = Effect.fn("spendGuestThumbnail")(function* () {
  const today = (yield* now).slice(0, 10);
  const spent = yield* run(
    `INSERT INTO system_state (key, value) VALUES (?1, ?2 || ' 1')
     ON CONFLICT (key) DO UPDATE SET value = CASE WHEN substr(value, 1, 10) = ?2
       THEN ?2 || ' ' || (CAST(substr(value, 12) AS INTEGER) + 1) ELSE excluded.value END
     WHERE substr(value, 1, 10) <> ?2 OR CAST(substr(value, 12) AS INTEGER) < ?3`,
    GUEST_COUNT,
    today,
    GUEST_THUMBNAILS_PER_DAY,
  );
  return spent > 0;
});

/** Where a picture is, for whoever the item belongs to. */
export const findThumbnail = Effect.fn("findThumbnail")(function* (
  actor: Actor,
  itemId: string,
  name: string,
) {
  const row = yield* first<{ key: string }>(
    `SELECT t.r2_key AS key FROM thumbnails t JOIN items i ON i.id = t.item_id
     WHERE i.id = ?1 AND i.workspace_id = ?2 AND i.deleted_at IS NULL AND t.r2_key = ?3`,
    itemId,
    actor.workspaceId,
    keyOf(itemId, name),
  );
  return row?.key ?? null;
});

/** The same for everyone, and only for what is in the public list. A draft never is. */
export const findPublicThumbnail = Effect.fn("findPublicThumbnail")(function* (
  itemId: string,
  name: string,
) {
  const row = yield* first<{ key: string }>(
    `SELECT t.r2_key AS key FROM thumbnails t JOIN items i ON i.id = t.item_id
     WHERE i.id = ?1 AND i.workspace_id = ${OWNER} AND i.deleted_at IS NULL
       AND i.visibility = 'public' AND t.r2_key = ?2 AND ${SHOWS_VERSION}`,
    itemId,
    keyOf(itemId, name),
  );
  return row?.key ?? null;
});

/** Opens a picture that was found. Null if a newer one took its place since. */
export const openThumbnail = (key: string) =>
  Effect.map(
    inBucket((bucket) => bucket.get(key)),
    (object) => object && { body: object.body, size: object.size },
  );

/** One that is about to be recorded is younger than this. */
const GRACE_MS = 10 * 60 * 1000;
const PAGE = 1000;

/**
 * Removes the pictures that no item has any more, and forgets those that are gone, so that they are
 * taken again. Restoring D1 can bring about both.
 */
export const sweepThumbnails = Effect.fn("sweepThumbnails")(function* () {
  yield* run(
    `DELETE FROM thumbnails
     WHERE item_id IN (SELECT id FROM items WHERE deleted_at IS NOT NULL)`,
  );
  // Read first: whatever is recorded by now is in the bucket already.
  const rows = yield* all<{ itemId: string; key: string }>(
    "SELECT item_id AS itemId, r2_key AS key FROM thumbnails WHERE r2_key IS NOT NULL",
  );
  const known = new Map(rows.map(({ itemId, key }) => [key, itemId]));
  const settled = (yield* Clock.currentTimeMillis) - GRACE_MS;
  let removed = 0;
  let cursor: string | undefined;
  do {
    const page: R2Objects = yield* inBucket((bucket) =>
      bucket.list({ prefix: THUMBNAILS, limit: PAGE, ...(cursor && { cursor }) }),
    );
    const unknown = page.objects.filter(({ key }) => !known.delete(key));
    const live = yield* findLive(unknown.map(({ key }) => itemOf(key)));
    const unused = unknown
      .filter(({ key, uploaded }) => uploaded.getTime() < settled || !live.has(itemOf(key)))
      .map(({ key }) => key);
    if (unused.length > 0) yield* inBucket((bucket) => bucket.delete(unused));
    removed += unused.length;
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  for (const [key, itemId] of known) {
    yield* run("DELETE FROM thumbnails WHERE item_id = ?1 AND r2_key = ?2", itemId, key);
  }
  return removed;
});

const itemOf = (key: string) => key.slice(THUMBNAILS.length, key.lastIndexOf("/"));

const findLive = Effect.fnUntraced(function* (ids: readonly string[]) {
  if (ids.length === 0) return new Set<string>();
  const rows = yield* all<{ id: string }>(
    `SELECT id FROM items
     WHERE deleted_at IS NULL AND id IN (SELECT value FROM json_each(?1))`,
    JSON.stringify(ids),
  );
  return new Set(rows.map(({ id }) => id));
});
