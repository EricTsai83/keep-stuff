import {
  DraftConflict,
  type FileKind,
  hasWords,
  type ListItemsInput,
  NotFound,
  type PreviewTarget,
  type VersionDetail,
  type Visibility,
} from "@keepstuff/core";
import * as Effect from "effect/Effect";
import { inBucket } from "./bucket.ts";
import { all, batch, first } from "./database.ts";
import { type FileRow, toStoredFile } from "./files.ts";
import {
  CHANGED_TAGS,
  recordOf,
  type SharingRow,
  type TagsRow,
  type VersionRow,
} from "./journal.ts";
import { type Actor, getItemState, StoreFault, tagsOfItem } from "./state.ts";

export type LibraryItem = {
  id: string;
  shareKey: string | null;
  visibility: Visibility;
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
  sharing_revision: number;
  latest_version: number;
  draft_revision: number;
  title: string;
  summary: string;
  tags: string;
  published_at: string | null;
  draft_updated_at: string | null;
  draft_fingerprint: string | null;
  has_unpublished_changes: number;
  draft_title: string | null;
  draft_summary: string | null;
  draft_tags: string | null;
  updated_at: string;
};

const TAGS = tagsOfItem("v.tags");
/** What publishing the draft would leave the item with. */
const DRAFT_TAGS = `CASE WHEN d.changes_tags = 0 THEN COALESCE(${TAGS}, d.tags) ELSE d.tags END`;

/** The tags of a version may have been changed since, which a draft that is the same would undo. */
const CHANGES_NO_TAGS = `(d.changes_tags = 0 OR d.tags = ${TAGS})`;

/**
 * An item shows its latest version's details, or its draft's while nothing is published. A draft is
 * done with if it was the same as the version of its time, once it is published, or once something
 * new is. An old version that is published again says nothing about the draft.
 */
const ITEMS = `
  SELECT i.id, i.public_id, i.visibility, i.sharing_revision, i.latest_version, i.draft_revision,
         i.updated_at,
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
  WHERE i.workspace_id = ?1 AND i.deleted_at IS NULL`;

const toItem = (row: ItemRow): LibraryItem => ({
  id: row.id,
  shareKey: row.public_id,
  visibility: row.visibility,
  sharingRevision: row.sharing_revision,
  latestVersion: row.latest_version,
  draftRevision: row.draft_revision,
  title: row.title,
  summary: row.summary,
  tags: JSON.parse(row.tags),
  publishedAt: row.published_at,
  draftUpdatedAt: row.draft_updated_at,
  draftFingerprint: row.draft_fingerprint,
  hasUnpublishedChanges: row.has_unpublished_changes === 1,
  ...(row.has_unpublished_changes === 1 &&
    row.latest_version > 0 && {
      draft: {
        title: row.draft_title ?? "",
        summary: row.draft_summary ?? "",
        tags: JSON.parse(row.draft_tags ?? "[]"),
      },
    }),
  updatedAt: row.updated_at,
});

/** D1 fails a query that returns more than 50 MB, and an item can have some kilobytes of text. */
const SEARCHED_AT_ONCE = 500;
const ORDER = {
  updated: {
    after: "(i.updated_at, i.id) < (?2, ?3)",
    by: "i.updated_at DESC, i.id DESC",
    cursor: (item: LibraryItem) => `${item.updatedAt}|${item.id}`,
  },
  id: { after: "i.id > ?3", by: "i.id", cursor: (item: LibraryItem) => `|${item.id}` },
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
    const rows = yield* all<ItemRow>(
      `${ITEMS}
         AND ((?2 IS NULL AND ?3 IS NULL) OR ${order.after})
       ORDER BY ${order.by} LIMIT ?4`,
      actor.workspaceId,
      updatedAt,
      id,
      atOnce,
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
  const [rows, versions, changes] = yield* batch([
    [`${ITEMS} AND i.id = ?2`, actor.workspaceId, itemId],
    [
      `SELECT version, fingerprint, title, published_at AS publishedAt, published_by AS publishedBy
       FROM versions WHERE item_id = ?1 AND workspace_id = ?2 ORDER BY version DESC`,
      itemId,
      actor.workspaceId,
    ],
    [`${CHANGED_TAGS} AND i.workspace_id = ?2`, itemId, actor.workspaceId],
  ]);
  const row = rows?.[0] as ItemRow | undefined;
  if (!row) {
    yield* getItemState(actor, itemId); // Explains why: deleted, foreign or unknown.
    return yield* new NotFound({ message: `"${itemId}" does not exist` });
  }
  const change = changes?.[0] as TagsRow | undefined;
  return {
    item: toItem(row),
    versions: (versions ?? []) as LibraryVersion[],
    tagsRecord: change ? recordOf.tags(change) : null,
  };
});

const OWN_VERSION = `FROM versions v JOIN items i ON i.id = v.item_id
  WHERE v.item_id = ?1 AND v.version = ?2 AND i.workspace_id = ?3 AND i.deleted_at IS NULL`;

/** Before signing an address, check the same target as a download without listing its files. */
export const requirePreview = Effect.fn("requirePreview")(function* (
  actor: Actor,
  itemId: string,
  target: PreviewTarget,
) {
  if (target.type === "version") {
    const found = yield* first(`SELECT 1 ${OWN_VERSION}`, itemId, target.number, actor.workspaceId);
    if (!found)
      return yield* new NotFound({ message: `"${itemId}" has no version ${target.number}` });
    return;
  }
  const draft = yield* first<{ revision: number }>(
    `SELECT d.revision FROM drafts d JOIN items i ON i.id = d.item_id
     WHERE i.id = ?1 AND i.workspace_id = ?2 AND d.workspace_id = ?2 AND i.deleted_at IS NULL`,
    itemId,
    actor.workspaceId,
  );
  if (!draft) {
    yield* getItemState(actor, itemId); // Explain a deleted, foreign or unknown item as getDraft does.
    return yield* new NotFound({ message: `"${itemId}" has no draft` });
  }
  if (draft.revision !== target.number) {
    const details = { currentRevision: draft.revision };
    return yield* new DraftConflict({ message: "The draft changed", details });
  }
});

export const getVersion = Effect.fn("getVersion")(function* (
  actor: Actor,
  itemId: string,
  version: number,
) {
  // Read at once, for the same reason as in `journalVersion`.
  const [versions, files] = yield* batch([
    [
      `SELECT v.title, v.summary, v.tags, v.fingerprint, v.published_at, v.published_by,
              v.is_restored
       ${OWN_VERSION}`,
      itemId,
      version,
      actor.workspaceId,
    ],
    [
      `SELECT f.kind, f.path, f.sha256, b.size, f.media_type
       FROM version_files f JOIN blobs b ON b.sha256 = f.sha256
       WHERE f.item_id = ?1 AND f.version = ?2 ORDER BY f.kind, f.path`,
      itemId,
      version,
    ],
  ]);
  const row = versions?.[0] as VersionRow | undefined;
  if (!row) return yield* new NotFound({ message: `"${itemId}" has no version ${version}` });
  const detail: VersionDetail = {
    itemId,
    version,
    title: row.title,
    summary: row.summary,
    tags: JSON.parse(row.tags),
    fingerprint: row.fingerprint,
    publishedAt: row.published_at,
    publishedBy: row.published_by,
    isRestored: row.is_restored === 1,
    files: ((files ?? []) as FileRow[]).map(toStoredFile),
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
  const row = yield* first<FileRow & { r2_key: string }>(
    `SELECT f.kind, f.path, f.sha256, b.size, f.media_type, b.r2_key
     FROM ${draft ? "draft_files" : "version_files"} f
     JOIN items i ON i.id = f.item_id
     JOIN blobs b ON b.sha256 = f.sha256
     WHERE f.item_id = ?1 AND i.workspace_id = ?2 AND i.deleted_at IS NULL
       AND f.kind = ?3 AND f.path = ?4 AND ${draft ? "?5 IS NULL" : "f.version = ?5"}`,
    itemId,
    actor.workspaceId,
    kind,
    path,
    draft ? null : from.version,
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
  const row = yield* first<SharingRow>(
    `SELECT id, public_id, visibility, sharing_revision FROM items
     WHERE id = ?1 AND workspace_id = ?2 AND deleted_at IS NULL AND sharing_revision > 0`,
    itemId,
    actor.workspaceId,
  );
  return row && recordOf.sharing(row);
});
