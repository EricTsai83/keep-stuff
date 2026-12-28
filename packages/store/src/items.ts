import {
  AppError,
  type FileKind,
  type ListItemsInput,
  type SharingRecord,
  type StoredFile,
  type VersionDetail,
  type Visibility,
} from "@keepstuff/core";
import { type FileRow, toStoredFile } from "./files.ts";
import { recordOf } from "./journal.ts";
import { type Actor, getItemState, type Store } from "./store.ts";

export type LibraryItem = {
  id: string;
  shareKey: string | null;
  visibility: Visibility;
  latestVersion: number;
  draftRevision: number;
  title: string;
  summary: string;
  tags: string[];
  publishedAt: string | null;
  draftUpdatedAt: string | null;
  draftFingerprint: string | null;
  hasUnpublishedChanges: boolean;
  updatedAt: string;
};

export type LibraryVersion = {
  version: number;
  fingerprint: string;
  title: string;
  publishedAt: string;
  publishedBy: string;
};

type ItemRow = {
  id: string;
  public_id: string | null;
  visibility: Visibility;
  latest_version: number;
  draft_revision: number;
  title: string;
  summary: string;
  tags: string;
  published_at: string | null;
  draft_updated_at: string | null;
  draft_fingerprint: string | null;
  has_unpublished_changes: number;
  updated_at: string;
};

/** An item shows its latest version's details, or its draft's while nothing is published. */
const ITEMS = `
  SELECT i.id, i.public_id, i.visibility, i.latest_version, i.draft_revision, i.updated_at,
         COALESCE(v.title, d.title) AS title, COALESCE(v.summary, d.summary) AS summary,
         COALESCE(v.tags, d.tags) AS tags, v.published_at, d.updated_at AS draft_updated_at,
         d.fingerprint AS draft_fingerprint,
         d.item_id IS NOT NULL AND d.fingerprint IS NOT v.fingerprint
           AND (v.published_at IS NULL OR d.updated_at > v.published_at) AS has_unpublished_changes
  FROM items i
  LEFT JOIN versions v ON v.item_id = i.id AND v.version = i.latest_version
  LEFT JOIN drafts d ON d.item_id = i.id
  WHERE i.workspace_id = ?1 AND i.deleted_at IS NULL`;

const toItem = (row: ItemRow): LibraryItem => ({
  id: row.id,
  shareKey: row.public_id,
  visibility: row.visibility,
  latestVersion: row.latest_version,
  draftRevision: row.draft_revision,
  title: row.title,
  summary: row.summary,
  tags: JSON.parse(row.tags),
  publishedAt: row.published_at,
  draftUpdatedAt: row.draft_updated_at,
  draftFingerprint: row.draft_fingerprint,
  hasUnpublishedChanges: row.has_unpublished_changes === 1,
  updatedAt: row.updated_at,
});

const ORDER = {
  updated: {
    after: "(i.updated_at, i.id) < (?3, ?4)",
    by: "i.updated_at DESC, i.id DESC",
    cursor: (item: LibraryItem) => `${item.updatedAt}|${item.id}`,
  },
  id: { after: "i.id > ?4", by: "i.id", cursor: (item: LibraryItem) => `|${item.id}` },
};

/** Lists items a page at a time. Every search term must match somewhere. */
export async function listItems(
  { db }: Store,
  actor: Actor,
  { query, cursor, limit, sort }: ListItemsInput,
): Promise<{ items: LibraryItem[]; nextCursor: string | null }> {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  const [updatedAt = null, id = null] = cursor?.split("|") ?? [];
  const order = ORDER[sort];
  const { results } = await db
    .prepare(
      `${ITEMS}
         AND NOT EXISTS (
           SELECT 1 FROM json_each(?2) AS term
           WHERE instr(lower(concat_ws(' ', i.id, v.title, v.summary, v.tags,
                                            d.title, d.summary, d.tags)), term.value) = 0)
         AND ((?3 IS NULL AND ?4 IS NULL) OR ${order.after})
       ORDER BY ${order.by} LIMIT ?5`,
    )
    .bind(actor.workspaceId, JSON.stringify(terms), updatedAt, id, limit + 1)
    .all<ItemRow>();

  const items = results.slice(0, limit).map(toItem);
  const last = items.at(-1);
  return { items, nextCursor: results.length > limit && last ? order.cursor(last) : null };
}

export async function getItem(
  store: Store,
  actor: Actor,
  itemId: string,
): Promise<{ item: LibraryItem; versions: LibraryVersion[] }> {
  const [row, { results: versions }] = await Promise.all([
    store.db.prepare(`${ITEMS} AND i.id = ?2`).bind(actor.workspaceId, itemId).first<ItemRow>(),
    store.db
      .prepare(
        `SELECT version, fingerprint, title, published_at AS publishedAt, published_by AS publishedBy
         FROM versions WHERE item_id = ?1 AND workspace_id = ?2 ORDER BY version DESC`,
      )
      .bind(itemId, actor.workspaceId)
      .all<LibraryVersion>(),
  ]);
  if (!row) {
    await getItemState(store, actor, itemId); // Explains why: deleted, foreign or unknown.
    throw new AppError("NOT_FOUND", `"${itemId}" does not exist`);
  }
  return { item: toItem(row), versions };
}

export async function getVersion(
  { db }: Store,
  actor: Actor,
  itemId: string,
  version: number,
): Promise<VersionDetail> {
  const [row, { results: files }] = await Promise.all([
    db
      .prepare(
        `SELECT v.title, v.summary, v.tags, v.fingerprint, v.published_at, v.published_by
         FROM versions v JOIN items i ON i.id = v.item_id
         WHERE v.item_id = ?1 AND v.version = ?2 AND i.workspace_id = ?3 AND i.deleted_at IS NULL`,
      )
      .bind(itemId, version, actor.workspaceId)
      .first<{
        title: string;
        summary: string;
        tags: string;
        fingerprint: string;
        published_at: string;
        published_by: string;
      }>(),
    db
      .prepare(
        `SELECT f.kind, f.path, f.sha256, b.size, f.media_type
         FROM version_files f JOIN blobs b ON b.sha256 = f.sha256
         WHERE f.item_id = ?1 AND f.version = ?2 ORDER BY f.kind, f.path`,
      )
      .bind(itemId, version)
      .all<FileRow>(),
  ]);
  if (!row) throw new AppError("NOT_FOUND", `"${itemId}" has no version ${version}`);
  return {
    itemId,
    version,
    title: row.title,
    summary: row.summary,
    tags: JSON.parse(row.tags),
    fingerprint: row.fingerprint,
    publishedAt: row.published_at,
    publishedBy: row.published_by,
    files: files.map(toStoredFile),
  };
}

/** Opens a stored file for the author, source files included. */
export async function openLibraryFile(
  { db, bucket }: Store,
  actor: Actor,
  itemId: string,
  from: { version: number } | "draft",
  kind: FileKind,
  path: string,
): Promise<{ file: StoredFile; body: ReadableStream }> {
  const draft = from === "draft";
  const row = await db
    .prepare(
      `SELECT f.kind, f.path, f.sha256, b.size, f.media_type, b.r2_key
       FROM ${draft ? "draft_files" : "version_files"} f
       JOIN items i ON i.id = f.item_id
       JOIN blobs b ON b.sha256 = f.sha256
       WHERE f.item_id = ?1 AND i.workspace_id = ?2 AND i.deleted_at IS NULL
         AND f.kind = ?3 AND f.path = ?4 AND ${draft ? "?5 IS NULL" : "f.version = ?5"}`,
    )
    .bind(itemId, actor.workspaceId, kind, path, draft ? null : from.version)
    .first<FileRow & { r2_key: string }>();
  if (!row) throw new AppError("NOT_FOUND", `${path} does not exist`);
  const object = await bucket.get(row.r2_key);
  // Not the caller's mistake, and not an answer that means the file was never there.
  if (!object) throw new Error(`File ${row.sha256} is missing from storage`);
  return { file: toStoredFile(row), body: object.body };
}

/** The current sharing state as an export record, or null if the item was never shared. */
export async function getSharingRecord(
  { db }: Store,
  actor: Actor,
  itemId: string,
): Promise<SharingRecord | null> {
  const row = await db
    .prepare(
      `SELECT id, public_id, visibility, sharing_revision FROM items
       WHERE id = ?1 AND workspace_id = ?2 AND deleted_at IS NULL AND sharing_revision > 0`,
    )
    .bind(itemId, actor.workspaceId)
    .first<Parameters<typeof recordOf.sharing>[0]>();
  return row && recordOf.sharing(row);
}
