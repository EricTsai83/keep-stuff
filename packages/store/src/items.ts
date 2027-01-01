import {
  type FileKind,
  hasWords,
  type ListItemsInput,
  NotFound,
  type VersionDetail,
} from "@keepstuff/core";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { inBucket } from "./bucket.ts";
import { Flag, JsonTexts, TextOrNull } from "./columns.ts";
import { all, batch, decodeAll, decodeFirst, first, raw, sql } from "./database.ts";
import { FileRow, toStoredFile } from "./files.ts";
import {
  changedTags,
  recordOf,
  SharingRow,
  StoredFileRow,
  TagsRow,
  VersionRow,
} from "./journal.ts";
import { type Actor, getItemState, StoreFault, tagsOfItem } from "./state.ts";
import { thumbnailName } from "./thumbnails.ts";

export type LibraryItem = {
  id: string;
  shareKey: string | null;
  visibility: SharingRow["visibility"];
  sharingRevision: number;
  latestVersion: number;
  draftRevision: number;
  title: string;
  summary: string;
  tags: string[];
  publishedAt: string | null;
  draftUpdatedAt: string | null;
  draftFingerprint: string | null;
  hasUnpublishedChanges: boolean;
  draft?: { title: string; summary: string; tags: string[] };
  updatedAt: string;
  /** The name of its picture, if there is one. */
  thumbnail: string | null;
};

const LibraryVersion = Schema.Struct({
  version: Schema.Int,
  fingerprint: Schema.String,
  title: Schema.String,
  publishedAt: Schema.String,
  publishedBy: Schema.String,
});
export type LibraryVersion = typeof LibraryVersion.Type;

const ItemRow = Schema.Struct({
  ...SharingRow.fields,
  latest_version: Schema.Int,
  draft_revision: Schema.Int,
  title: Schema.String,
  summary: Schema.String,
  tags: JsonTexts,
  published_at: TextOrNull,
  draft_updated_at: TextOrNull,
  draft_fingerprint: TextOrNull,
  has_unpublished_changes: Flag,
  draft_title: TextOrNull,
  draft_summary: TextOrNull,
  draft_tags: Schema.NullOr(JsonTexts),
  updated_at: Schema.String,
  thumbnail: TextOrNull,
});
type ItemRow = typeof ItemRow.Type;

const TAGS = tagsOfItem(sql`v.tags`);
/** What publishing the draft would leave the item with. */
const DRAFT_TAGS = sql`CASE WHEN d.changes_tags = 0 THEN COALESCE(${TAGS}, d.tags) ELSE d.tags END`;

/** The tags of a version may have been changed since, which a draft that is the same would undo. */
const CHANGES_NO_TAGS = sql`(d.changes_tags = 0 OR d.tags = ${TAGS})`;

/**
 * An item shows its latest version's details, or its draft's while nothing is published. A draft is
 * done with if it was the same as the version of its time, once it is published, or once something
 * new is. An old version that is published again says nothing about the draft.
 */
const itemsOf = ({ workspaceId }: Actor) => sql`
  SELECT i.id, i.public_id, i.visibility, i.sharing_revision, i.latest_version, i.draft_revision,
         i.updated_at, t.r2_key AS thumbnail,
         COALESCE(v.title, d.title) AS title, COALESCE(v.summary, d.summary) AS summary,
         COALESCE(${TAGS}, d.tags) AS tags, v.published_at, d.updated_at AS draft_updated_at,
         d.fingerprint AS draft_fingerprint,
         d.title AS draft_title, d.summary AS draft_summary, ${DRAFT_TAGS} AS draft_tags,
         d.item_id IS NOT NULL
           -- The latest version when the draft was saved.
           AND (d.fingerprint IS NOT (
             SELECT fingerprint FROM versions
             WHERE item_id = i.id AND published_at < d.updated_at ORDER BY version DESC LIMIT 1)
             -- Or it brings back the tags of that version, which were changed since.
             OR NOT ${CHANGES_NO_TAGS})
           AND NOT EXISTS (
             SELECT 1 FROM versions later
             WHERE later.item_id = i.id AND later.published_at >= d.updated_at
               AND (later.is_restored = 0
                 OR (later.fingerprint = d.fingerprint AND ${CHANGES_NO_TAGS}))
           ) AS has_unpublished_changes
  FROM items i
  LEFT JOIN versions v ON v.item_id = i.id AND v.version = i.latest_version
  LEFT JOIN drafts d ON d.item_id = i.id
  LEFT JOIN thumbnails t ON t.item_id = i.id
  WHERE i.workspace_id = ${workspaceId} AND i.deleted_at IS NULL`;

const toItem = (row: ItemRow): LibraryItem => ({
  id: row.id,
  shareKey: row.public_id,
  visibility: row.visibility,
  sharingRevision: row.sharing_revision,
  latestVersion: row.latest_version,
  draftRevision: row.draft_revision,
  title: row.title,
  summary: row.summary,
  tags: row.tags,
  publishedAt: row.published_at,
  draftUpdatedAt: row.draft_updated_at,
  draftFingerprint: row.draft_fingerprint,
  hasUnpublishedChanges: row.has_unpublished_changes,
  ...(row.has_unpublished_changes &&
    row.latest_version > 0 && {
      draft: {
        title: row.draft_title ?? "",
        summary: row.draft_summary ?? "",
        tags: row.draft_tags ?? [],
      },
    }),
  updatedAt: row.updated_at,
  thumbnail: row.thumbnail && thumbnailName(row.thumbnail),
});

/** D1 fails a query that returns more than 50 MB, and an item can have some kilobytes of text. */
const SEARCHED_AT_ONCE = 500;
const ORDER = {
  updated: {
    after: (updatedAt: string | null, id: string | null) =>
      sql`(i.updated_at, i.id) < (${updatedAt}, ${id})`,
    by: sql`i.updated_at DESC, i.id DESC`,
    cursor: (item: LibraryItem) => `${item.updatedAt}|${item.id}`,
  },
  id: {
    after: (_: string | null, id: string | null) => sql`i.id > ${id}`,
    by: sql`i.id`,
    cursor: (item: LibraryItem) => `|${item.id}`,
  },
};

/** What a search looks at. A draft that is done with is not shown anywhere. */
const textsOf = ({ id, title, summary, tags, draft }: LibraryItem) => [
  id,
  title,
  summary,
  ...tags,
  ...(draft ? [draft.title, draft.summary, ...draft.tags] : []),
];

/** Lists items a page at a time. A search reads on until it has a page, because SQL cannot tell. */
export const listItems = Effect.fn("listItems")(function* (
  actor: Actor,
  { query, cursor, limit, sort }: ListItemsInput,
) {
  const order = ORDER[sort];
  const atOnce = query ? SEARCHED_AT_ONCE : limit + 1;
  const found: LibraryItem[] = [];
  let from = cursor;
  let read: LibraryItem[];
  do {
    const [updatedAt = null, id = null] = from?.split("|") ?? [];
    const rows = yield* all(
      ItemRow,
      sql`${itemsOf(actor)}
         AND ((${updatedAt} IS NULL AND ${id} IS NULL) OR ${order.after(updatedAt, id)})
       ORDER BY ${order.by} LIMIT ${atOnce}`,
    );
    read = rows.map(toItem);
    found.push(...read.filter((item) => hasWords(textsOf(item), query)));
    const end = read.at(-1);
    if (end) from = order.cursor(end);
  } while (found.length <= limit && read.length === atOnce);
  const items = found.slice(0, limit);
  const last = items.at(-1);
  return { items, nextCursor: found.length > limit && last ? order.cursor(last) : null };
});

export const getItem = Effect.fn("getItem")(function* (actor: Actor, itemId: string) {
  // Read at once, or a publish in between would leave the latest version out of the list.
  const [rows, versionRows, changes] = yield* batch([
    sql`${itemsOf(actor)} AND i.id = ${itemId}`,
    sql`SELECT version, fingerprint, title, published_at AS publishedAt, published_by AS publishedBy
       FROM versions WHERE item_id = ${itemId} AND workspace_id = ${actor.workspaceId}
       ORDER BY version DESC`,
    sql`${changedTags(itemId)} AND i.workspace_id = ${actor.workspaceId}`,
  ]);
  const row = yield* decodeFirst(ItemRow, rows);
  if (!row) {
    yield* getItemState(actor, itemId); // Explains why: deleted, foreign or unknown.
    return yield* new NotFound({ message: `"${itemId}" does not exist` });
  }
  const change = yield* decodeFirst(TagsRow, changes);
  return {
    item: toItem(row),
    versions: yield* decodeAll(LibraryVersion, versionRows),
    tagsRecord: change ? recordOf.tags(change) : null,
  };
});

export const getVersion = Effect.fn("getVersion")(function* (
  actor: Actor,
  itemId: string,
  version: number,
) {
  // Read at once, for the same reason as in `journalVersion`.
  const [versions, versionFiles] = yield* batch([
    sql`SELECT v.title, v.summary, v.tags, v.fingerprint, v.published_at, v.published_by,
              v.is_restored
       FROM versions v JOIN items i ON i.id = v.item_id
       WHERE v.item_id = ${itemId} AND v.version = ${version}
         AND i.workspace_id = ${actor.workspaceId} AND i.deleted_at IS NULL`,
    sql`SELECT f.kind, f.path, f.sha256, b.size, f.media_type
       FROM version_files f JOIN blobs b ON b.sha256 = f.sha256
       WHERE f.item_id = ${itemId} AND f.version = ${version} ORDER BY f.kind, f.path`,
  ]);
  const row = yield* decodeFirst(VersionRow, versions);
  if (!row) return yield* new NotFound({ message: `"${itemId}" has no version ${version}` });
  const files = yield* decodeAll(FileRow, versionFiles);
  const detail: VersionDetail = {
    itemId,
    version,
    title: row.title,
    summary: row.summary,
    tags: row.tags,
    fingerprint: row.fingerprint,
    publishedAt: row.published_at,
    publishedBy: row.published_by,
    isRestored: row.is_restored,
    files: files.map(toStoredFile),
  };
  return detail;
});

/** Opens a stored file for the author, source files included. */
export const openLibraryFile = Effect.fn("openLibraryFile")(function* (
  actor: Actor,
  itemId: string,
  from: { version: number } | "draft",
  kind: FileKind,
  path: string,
) {
  const draft = from === "draft";
  const isVersion = draft ? sql`` : sql`AND f.version = ${from.version}`;
  const row = yield* first(
    StoredFileRow,
    sql`SELECT f.kind, f.path, f.sha256, b.size, f.media_type, b.r2_key
     FROM ${raw(draft ? "draft_files" : "version_files")} f
     JOIN items i ON i.id = f.item_id
     JOIN blobs b ON b.sha256 = f.sha256
     WHERE f.item_id = ${itemId} AND i.workspace_id = ${actor.workspaceId} AND i.deleted_at IS NULL
       AND f.kind = ${kind} AND f.path = ${path} ${isVersion}`,
  );
  if (!row) return yield* new NotFound({ message: `${path} does not exist` });
  const object = yield* inBucket((bucket) => bucket.get(row.r2_key));
  // Not the caller's mistake, and not an answer that means the file was never there.
  if (!object) {
    return yield* new StoreFault({ message: `File ${row.sha256} is missing from storage` });
  }
  return { file: toStoredFile(row), body: object.body };
});

/** The current sharing state as an export record, or null if the item was never shared. */
export const getSharingRecord = Effect.fn("getSharingRecord")(function* (
  actor: Actor,
  itemId: string,
) {
  const row = yield* first(
    SharingRow,
    sql`SELECT id, public_id, visibility, sharing_revision FROM items
     WHERE id = ${itemId} AND workspace_id = ${actor.workspaceId} AND deleted_at IS NULL
       AND sharing_revision > 0`,
  );
  return row && recordOf.sharing(row);
});
