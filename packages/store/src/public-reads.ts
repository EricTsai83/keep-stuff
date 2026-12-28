import type { FileKind, PreviewClaims, SharedAddress, Visibility } from "@keepstuff/core";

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

const SHARED = `i.deleted_at IS NULL AND i.visibility <> 'private'
  AND (i.public_id = ?1 OR (i.id = ?1 AND (i.visibility = 'public' OR i.public_id = ?2)))`;

export type PublicFile = {
  r2Key: string;
  sha256: string;
  size: number;
  mediaType: string;
  visibility: Visibility;
};

const FILE_COLUMNS = `b.r2_key AS r2Key, b.sha256, b.size, f.media_type AS mediaType, i.visibility`;

export function findSharedFile(
  db: D1Database,
  { name, key }: ReaderAddress,
  version: number,
  path: string,
) {
  return db
    .prepare(
      `SELECT ${FILE_COLUMNS}
       FROM items i
       JOIN version_files f ON f.item_id = i.id AND f.version = ?3 AND f.kind = 'site' AND f.path = ?4
       JOIN blobs b ON b.sha256 = f.sha256
       WHERE ${SHARED}`,
    )
    .bind(name, key, version, path)
    .first<PublicFile>();
}

/** The caller must have verified the token these claims come from. */
export function findPreviewFile(db: D1Database, { itemId, target }: PreviewClaims, path: string) {
  const files =
    target.type === "version"
      ? "version_files f ON f.item_id = i.id AND f.version = ?2"
      : "draft_files f ON f.item_id = i.id AND i.draft_revision = ?2";
  return db
    .prepare(
      `SELECT ${FILE_COLUMNS}
       FROM items i JOIN ${files} AND f.kind = 'site' AND f.path = ?3
       JOIN blobs b ON b.sha256 = f.sha256
       WHERE i.id = ?1 AND i.deleted_at IS NULL`,
    )
    .bind(itemId, target.number, path)
    .first<PublicFile>();
}

export type SharedItem = SharedAddress & {
  version: number;
  title: string;
  summary: string;
  publishedAt: string;
};

const ADDRESS_COLUMNS = "i.id, i.public_id AS shareKey, i.visibility";
const ITEM_COLUMNS = `${ADDRESS_COLUMNS}, v.version, v.title, v.summary,
  v.published_at AS publishedAt`;

export function findSharedItem(db: D1Database, { name, key }: ReaderAddress) {
  return db
    .prepare(
      `SELECT ${ITEM_COLUMNS}
       FROM items i JOIN versions v ON v.item_id = i.id AND v.version = i.latest_version
       WHERE ${SHARED}`,
    )
    .bind(name, key)
    .first<SharedItem>();
}

export type SharedVersion = SharedAddress & {
  version: number;
  title: string;
  publishedAt: string;
};

/** Newest first. Empty when the item is not shared. */
export async function listSharedVersions(db: D1Database, { name, key }: ReaderAddress) {
  const { results } = await db
    .prepare(
      `SELECT ${ADDRESS_COLUMNS}, v.version, v.title, v.published_at AS publishedAt
       FROM items i JOIN versions v ON v.item_id = i.id WHERE ${SHARED}
       ORDER BY v.version DESC`,
    )
    .bind(name, key)
    .all<SharedVersion>();
  return results;
}

export async function findSharedManifest(
  db: D1Database,
  { name, key }: ReaderAddress,
  version: number,
) {
  const [versionResult, filesResult] = await db.batch([
    db
      .prepare(
        `SELECT ${ITEM_COLUMNS}, v.tags, v.fingerprint
         FROM items i JOIN versions v ON v.item_id = i.id AND v.version = ?3 WHERE ${SHARED}`,
      )
      .bind(name, key, version),
    db
      .prepare(
        `SELECT f.path, f.media_type AS mediaType, b.size, f.sha256
         FROM items i
         JOIN version_files f ON f.item_id = i.id AND f.version = ?3 AND f.kind = 'site'
         JOIN blobs b ON b.sha256 = f.sha256
         WHERE ${SHARED} ORDER BY f.path`,
      )
      .bind(name, key, version),
  ]);
  const row = versionResult?.results[0] as
    | (SharedItem & { tags: string; fingerprint: string })
    | undefined;
  if (!row) return null;
  type ManifestFile = { path: string; mediaType: string; size: number; sha256: string };
  const files = (filesResult?.results ?? []) as ManifestFile[];
  return { ...row, tags: JSON.parse(row.tags) as string[], files };
}

export async function listPublicItems(db: D1Database, limit = 1000) {
  const { results } = await db
    .prepare(
      `SELECT ${ITEM_COLUMNS}, v.tags
       FROM items i JOIN versions v ON v.item_id = i.id AND v.version = i.latest_version
       WHERE i.visibility = 'public' AND i.deleted_at IS NULL
       ORDER BY v.published_at DESC LIMIT ?1`,
    )
    .bind(limit)
    .all<SharedItem & { tags: string }>();
  return results.map((row) => ({ ...row, tags: JSON.parse(row.tags) as string[] }));
}

export type PublicItem = Awaited<ReturnType<typeof listPublicItems>>[number];
export type { FileKind };
