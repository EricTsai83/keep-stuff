import type { FileKind, PreviewClaims, Visibility } from "@keepstuff/core";

/**
 * Everything the content Worker may read. Each query checks access itself, in the same statement
 * that finds the data, so no caller can forget to.
 */

const SHARED = "i.public_id = ?1 AND i.visibility <> 'private' AND i.deleted_at IS NULL";

export type PublicFile = {
  r2Key: string;
  sha256: string;
  size: number;
  mediaType: string;
  visibility: Visibility;
};

const FILE_COLUMNS = `b.r2_key AS r2Key, b.sha256, b.size, f.media_type AS mediaType, i.visibility`;

export function findSharedFile(db: D1Database, publicId: string, version: number, path: string) {
  return db
    .prepare(
      `SELECT ${FILE_COLUMNS}
       FROM items i
       JOIN version_files f ON f.item_id = i.id AND f.version = ?2 AND f.kind = 'site' AND f.path = ?3
       JOIN blobs b ON b.sha256 = f.sha256
       WHERE ${SHARED}`,
    )
    .bind(publicId, version, path)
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

export type SharedItem = {
  publicId: string;
  visibility: Visibility;
  version: number;
  title: string;
  summary: string;
  publishedAt: string;
};

const ITEM_COLUMNS = `i.public_id AS publicId, i.visibility, v.version, v.title, v.summary,
  v.published_at AS publishedAt`;

export function findSharedItem(db: D1Database, publicId: string) {
  return db
    .prepare(
      `SELECT ${ITEM_COLUMNS}
       FROM items i JOIN versions v ON v.item_id = i.id AND v.version = i.latest_version
       WHERE ${SHARED}`,
    )
    .bind(publicId)
    .first<SharedItem>();
}

export type SharedVersion = {
  visibility: Visibility;
  version: number;
  title: string;
  publishedAt: string;
};

/** Newest first. Empty when the item is not shared. */
export async function listSharedVersions(db: D1Database, publicId: string) {
  const { results } = await db
    .prepare(
      `SELECT i.visibility, v.version, v.title, v.published_at AS publishedAt
       FROM items i JOIN versions v ON v.item_id = i.id WHERE ${SHARED}
       ORDER BY v.version DESC`,
    )
    .bind(publicId)
    .all<SharedVersion>();
  return results;
}

export async function findSharedManifest(db: D1Database, publicId: string, version: number) {
  const [versionResult, filesResult] = await db.batch([
    db
      .prepare(
        `SELECT ${ITEM_COLUMNS}, v.tags, v.fingerprint
         FROM items i JOIN versions v ON v.item_id = i.id AND v.version = ?2 WHERE ${SHARED}`,
      )
      .bind(publicId, version),
    db
      .prepare(
        `SELECT f.path, f.media_type AS mediaType, b.size, f.sha256
         FROM items i
         JOIN version_files f ON f.item_id = i.id AND f.version = ?2 AND f.kind = 'site'
         JOIN blobs b ON b.sha256 = f.sha256
         WHERE ${SHARED} ORDER BY f.path`,
      )
      .bind(publicId, version),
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
