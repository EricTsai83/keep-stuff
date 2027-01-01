import type { PreviewClaims, SharedAddress, Visibility } from "@keepstuff/core";
import * as Effect from "effect/Effect";
import { all, batch, first } from "./database.ts";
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
const SHARED = `i.workspace_id = ${OWNER} AND i.deleted_at IS NULL AND i.visibility <> 'private'
  AND (i.public_id = ?1 OR (i.id = ?1 AND (i.visibility = 'public' OR i.public_id = ?2)))`;

export type PublicFile = {
  r2Key: string;
  sha256: string;
  size: number;
  mediaType: string;
  visibility: Visibility;
};

const FILE_COLUMNS = `b.r2_key AS r2Key, b.sha256, b.size, f.media_type AS mediaType, i.visibility`;

export const findSharedFile = ({ name, key }: ReaderAddress, version: number, path: string) =>
  first<PublicFile>(
    `SELECT ${FILE_COLUMNS}
     FROM items i
     JOIN version_files f ON f.item_id = i.id AND f.version = ?3 AND f.kind = 'site' AND f.path = ?4
     JOIN blobs b ON b.sha256 = f.sha256
     WHERE ${SHARED}`,
    name,
    key,
    version,
    path,
  );

/**
 * The caller must have verified the token these claims come from. The item has to belong to whom they
 * say, as somebody else may use the ID once a guest is gone. A trial has to be running at `time`.
 */
export function findPreviewFile({ itemId, target, guest }: PreviewClaims, path: string, time = "") {
  const files =
    target.type === "version"
      ? "version_files f ON f.item_id = i.id AND f.version = ?2"
      : "draft_files f ON f.item_id = i.id AND i.draft_revision = ?2";
  return first<PublicFile>(
    `SELECT ${FILE_COLUMNS}
     FROM items i JOIN ${files} AND f.kind = 'site' AND f.path = ?3
     JOIN blobs b ON b.sha256 = f.sha256
     WHERE i.id = ?1 AND i.deleted_at IS NULL
       AND i.workspace_id = COALESCE(?4, ${OWNER})
       AND (?4 IS NULL OR EXISTS (
         SELECT 1 FROM guests g WHERE g.workspace_id = ?4 AND ${isRunning("?5")}))`,
    itemId,
    target.number,
    path,
    guest ?? null,
    time,
  );
}

/**
 * Whether the draft made way for a newer one, whose files are the only ones left. Like above, only
 * for claims from a verified token.
 */
export const isDraftReplaced = ({ itemId, target, guest }: PreviewClaims) =>
  target.type === "draft"
    ? first(
        `SELECT 1 FROM items WHERE id = ?1 AND deleted_at IS NULL AND draft_revision > ?2
           AND workspace_id = COALESCE(?3, ${OWNER})`,
        itemId,
        target.number,
        guest ?? null,
      ).pipe(Effect.map((row) => row !== null))
    : Effect.succeed(false);

export type SharedItem = SharedAddress & {
  version: number;
  title: string;
  summary: string;
  publishedAt: string;
};

const ADDRESS_COLUMNS = "i.id, i.public_id AS shareKey, i.visibility";
const ITEM_COLUMNS = `${ADDRESS_COLUMNS}, v.version, v.title, v.summary,
  v.published_at AS publishedAt`;

export const findSharedItem = ({ name, key }: ReaderAddress) =>
  first<SharedItem>(
    `SELECT ${ITEM_COLUMNS}
     FROM items i JOIN versions v ON v.item_id = i.id AND v.version = i.latest_version
     WHERE ${SHARED}`,
    name,
    key,
  );

export type SharedVersion = SharedAddress & {
  version: number;
  title: string;
  publishedAt: string;
};

/** Newest first. Empty when the item is not shared. */
export const listSharedVersions = ({ name, key }: ReaderAddress) =>
  all<SharedVersion>(
    `SELECT ${ADDRESS_COLUMNS}, v.version, v.title, v.published_at AS publishedAt
     FROM items i JOIN versions v ON v.item_id = i.id WHERE ${SHARED}
     ORDER BY v.version DESC`,
    name,
    key,
  );

export const findSharedManifest = Effect.fn("findSharedManifest")(function* (
  { name, key }: ReaderAddress,
  version: number,
) {
  const [versions, files] = yield* batch([
    [
      `SELECT ${ITEM_COLUMNS}, v.tags, v.fingerprint
       FROM items i JOIN versions v ON v.item_id = i.id AND v.version = ?3 WHERE ${SHARED}`,
      name,
      key,
      version,
    ],
    [
      `SELECT f.path, f.media_type AS mediaType, b.size, f.sha256
       FROM items i
       JOIN version_files f ON f.item_id = i.id AND f.version = ?3 AND f.kind = 'site'
       JOIN blobs b ON b.sha256 = f.sha256
       WHERE ${SHARED} ORDER BY f.path`,
      name,
      key,
      version,
    ],
  ]);
  const row = versions?.[0] as (SharedItem & { tags: string; fingerprint: string }) | undefined;
  if (!row) return null;
  type ManifestFile = { path: string; mediaType: string; size: number; sha256: string };
  return {
    ...row,
    tags: JSON.parse(row.tags) as string[],
    files: (files ?? []) as readonly ManifestFile[],
  };
});

export const listPublicItems = Effect.fn("listPublicItems")(function* (limit = 1000) {
  const rows = yield* all<SharedItem & { tags: string; thumbnail: string | null }>(
    `SELECT ${ITEM_COLUMNS}, ${tagsOfItem("v.tags")} AS tags, t.r2_key AS thumbnail
     FROM items i JOIN versions v ON v.item_id = i.id AND v.version = i.latest_version
     LEFT JOIN thumbnails t ON t.item_id = i.id AND ${SHOWS_VERSION}
     WHERE i.workspace_id = ${OWNER} AND i.visibility = 'public' AND i.deleted_at IS NULL
     ORDER BY v.published_at DESC LIMIT ?1`,
    limit,
  );
  return rows.map((row) => ({
    ...row,
    tags: JSON.parse(row.tags) as string[],
    thumbnail: row.thumbnail && thumbnailName(row.thumbnail),
  }));
});

export type PublicItem = Effect.Success<ReturnType<typeof listPublicItems>>[number];
