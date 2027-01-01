import type { PreviewClaims } from "@keepstuff/core";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { JsonTexts, TextOrNull, VisibilityColumn } from "./columns.ts";
import { all, batch, decodeAll, decodeFirst, exists, first, sql } from "./database.ts";
import { OWNER, tagsOfItem } from "./state.ts";
import { SHOWS_VERSION, thumbnailName } from "./thumbnails.ts";
import { isRunning } from "./trials.ts";

/**
 * Everything the content Worker may read. Each query checks access itself, in the same statement
 * that finds the data, so no caller can forget to.
 */

/**
 * What a reader's URL says about the item. `name` is an item's ID or a share key. An ID alone
 * opens public items only. An item shared by link also needs its key, from the query of a share
 * link. A key as the name stands on its own: version URLs use it, and so do the share links from
 * before the key moved to the query.
 */
export type ReaderAddress = { name: string; key: string | null };

/** Guests cannot share anything. */
const isShared = ({ name, key }: ReaderAddress) =>
  sql`i.workspace_id = ${OWNER} AND i.deleted_at IS NULL AND i.visibility <> 'private'
  AND (i.public_id = ${name}
       OR (i.id = ${name} AND (i.visibility = 'public' OR i.public_id = ${key})))`;

const PublicFile = Schema.Struct({
  r2Key: Schema.String,
  sha256: Schema.String,
  size: Schema.Int,
  mediaType: Schema.String,
  visibility: VisibilityColumn,
});
export type PublicFile = typeof PublicFile.Type;

const FILE_COLUMNS = sql`b.r2_key AS r2Key, b.sha256, b.size, f.media_type AS mediaType, i.visibility`;

export const findSharedFile = (address: ReaderAddress, version: number, path: string) =>
  first(
    PublicFile,
    sql`SELECT ${FILE_COLUMNS}
     FROM items i
     JOIN version_files f ON f.item_id = i.id AND f.version = ${version}
       AND f.kind = 'site' AND f.path = ${path}
     JOIN blobs b ON b.sha256 = f.sha256
     WHERE ${isShared(address)}`,
  );

/**
 * The caller must have verified the token these claims come from. The item has to belong to whom they
 * say, as somebody else may use the ID once a guest is gone. A trial has to be running at `time`.
 */
export function findPreviewFile({ itemId, target, guest }: PreviewClaims, path: string, time = "") {
  const files =
    target.type === "version"
      ? sql`version_files f ON f.item_id = i.id AND f.version = ${target.number}`
      : sql`draft_files f ON f.item_id = i.id AND i.draft_revision = ${target.number}`;
  return first(
    PublicFile,
    sql`SELECT ${FILE_COLUMNS}
     FROM items i JOIN ${files} AND f.kind = 'site' AND f.path = ${path}
     JOIN blobs b ON b.sha256 = f.sha256
     WHERE i.id = ${itemId} AND i.deleted_at IS NULL
       AND i.workspace_id = COALESCE(${guest ?? null}, ${OWNER})
       AND (${guest ?? null} IS NULL OR EXISTS (
         SELECT 1 FROM guests g WHERE g.workspace_id = ${guest ?? null} AND ${isRunning(time)}))`,
  );
}

/**
 * Whether the draft made way for a newer one, whose files are the only ones left. Like above, only
 * for claims from a verified token.
 */
export const isDraftReplaced = ({ itemId, target, guest }: PreviewClaims) =>
  target.type === "draft"
    ? exists(
        sql`SELECT 1 FROM items
          WHERE id = ${itemId} AND deleted_at IS NULL AND draft_revision > ${target.number}
            AND workspace_id = COALESCE(${guest ?? null}, ${OWNER})`,
      )
    : Effect.succeed(false);

const SharedVersion = Schema.Struct({
  id: Schema.String,
  shareKey: TextOrNull,
  visibility: VisibilityColumn,
  version: Schema.Int,
  title: Schema.String,
  publishedAt: Schema.String,
});
export type SharedVersion = typeof SharedVersion.Type;

const SharedItem = Schema.Struct({ ...SharedVersion.fields, summary: Schema.String });
export type SharedItem = typeof SharedItem.Type;

const ADDRESS_COLUMNS = sql`i.id, i.public_id AS shareKey, i.visibility`;
const ITEM_COLUMNS = sql`${ADDRESS_COLUMNS}, v.version, v.title, v.summary,
  v.published_at AS publishedAt`;

export const findSharedItem = (address: ReaderAddress) =>
  first(
    SharedItem,
    sql`SELECT ${ITEM_COLUMNS}
     FROM items i JOIN versions v ON v.item_id = i.id AND v.version = i.latest_version
     WHERE ${isShared(address)}`,
  );

/** Newest first. Empty when the item is not shared. */
export const listSharedVersions = (address: ReaderAddress) =>
  all(
    SharedVersion,
    sql`SELECT ${ADDRESS_COLUMNS}, v.version, v.title, v.published_at AS publishedAt
     FROM items i JOIN versions v ON v.item_id = i.id WHERE ${isShared(address)}
     ORDER BY v.version DESC`,
  );

const SharedManifest = Schema.Struct({
  ...SharedItem.fields,
  tags: JsonTexts,
  fingerprint: Schema.String,
});
const ManifestFile = Schema.Struct({
  path: Schema.String,
  mediaType: Schema.String,
  size: Schema.Int,
  sha256: Schema.String,
});

export const findSharedManifest = Effect.fn("findSharedManifest")(function* (
  address: ReaderAddress,
  version: number,
) {
  const [versions, files] = yield* batch([
    sql`SELECT ${ITEM_COLUMNS}, v.tags, v.fingerprint
       FROM items i JOIN versions v ON v.item_id = i.id AND v.version = ${version}
       WHERE ${isShared(address)}`,
    sql`SELECT f.path, f.media_type AS mediaType, b.size, f.sha256
       FROM items i
       JOIN version_files f ON f.item_id = i.id AND f.version = ${version} AND f.kind = 'site'
       JOIN blobs b ON b.sha256 = f.sha256
       WHERE ${isShared(address)} ORDER BY f.path`,
  ]);
  const row = yield* decodeFirst(SharedManifest, versions);
  return row && { ...row, files: yield* decodeAll(ManifestFile, files) };
});

const PublicRow = Schema.Struct({ ...SharedItem.fields, tags: JsonTexts, thumbnail: TextOrNull });

export const listPublicItems = Effect.fn("listPublicItems")(function* (limit = 1000) {
  const rows = yield* all(
    PublicRow,
    sql`SELECT ${ITEM_COLUMNS}, ${tagsOfItem(sql`v.tags`)} AS tags, t.r2_key AS thumbnail
     FROM items i JOIN versions v ON v.item_id = i.id AND v.version = i.latest_version
     LEFT JOIN thumbnails t ON t.item_id = i.id AND ${SHOWS_VERSION}
     WHERE i.workspace_id = ${OWNER} AND i.visibility = 'public' AND i.deleted_at IS NULL
     ORDER BY v.published_at DESC LIMIT ${limit}`,
  );
  return rows.map((row) => ({
    ...row,
    thumbnail: row.thumbnail && thumbnailName(row.thumbnail),
  }));
});

export type PublicItem = Effect.Success<ReturnType<typeof listPublicItems>>[number];
