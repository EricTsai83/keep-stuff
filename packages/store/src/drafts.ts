import {
  AppError,
  type DraftDetail,
  fingerprint,
  type SaveDraftInput,
  type VersionContent,
} from "@keepstuff/core";
import { assertFilesReady, type FileRow, fileRows, filesParameter, toStoredFile } from "./files.ts";
import { type Actor, findItemState, getItemState, now, type Store } from "./store.ts";

type DraftRow = {
  revision: number;
  base_version: number;
  title: string;
  summary: string;
  tags: string;
  fingerprint: string;
  updated_at: string;
  updated_by: string;
};

/** Replaces the draft, unless someone else saved since the caller last read it. */
export async function saveDraft(
  store: Store,
  actor: Actor,
  itemId: string,
  { expectedRevision, baseVersion, content }: SaveDraftInput,
): Promise<{ revision: number; updatedAt: string }> {
  const contentFingerprint = await fingerprint(content);

  const checkState = async () => {
    const item = await findItemState(store, actor, itemId);
    const current = item?.draft_revision ?? 0;
    if (current === expectedRevision + 1) {
      const draft = await selectDraft(store, itemId).first<DraftRow>();
      if (draft?.fingerprint === contentFingerprint) {
        return { revision: draft.revision, updatedAt: draft.updated_at };
      }
    }
    if (current !== expectedRevision) {
      throw new AppError("DRAFT_CONFLICT", "The draft was saved by someone else", {
        currentRevision: current,
      });
    }
    await assertFilesReady(store, content.files);
    return null;
  };

  const earlierResult = await checkState();
  if (earlierResult) return earlierResult;

  const revision = expectedRevision + 1;
  const updatedAt = now();
  try {
    await store.db.batch([
      insertItem(store, actor, itemId, updatedAt),
      store.db.prepare("DELETE FROM draft_files WHERE item_id = ?1").bind(itemId),
      store.db.prepare("DELETE FROM drafts WHERE item_id = ?1").bind(itemId),
      // The subquery is NULL when the revision is stale, which fails NOT NULL and rolls back.
      store.db
        .prepare(
          `INSERT INTO drafts (item_id, workspace_id, revision, base_version, title, summary, tags,
                               fingerprint, updated_by, updated_at)
           VALUES (?1, (SELECT workspace_id FROM items
                        WHERE id = ?1 AND workspace_id = ?2 AND deleted_at IS NULL
                          AND draft_revision = ?3),
                   ?3 + 1, ?4, ?5, ?6, ?7, ?8, ?9, ?10)`,
        )
        .bind(
          itemId,
          actor.workspaceId,
          expectedRevision,
          baseVersion,
          content.title,
          content.summary,
          JSON.stringify(content.tags),
          contentFingerprint,
          actor.name,
          updatedAt,
        ),
      store.db
        .prepare(
          `INSERT INTO draft_files (item_id, kind, path, sha256, media_type)
           SELECT ?1, kind, path, sha256, media_type FROM (${fileRows("?2")})`,
        )
        .bind(itemId, filesParameter(content.files)),
      store.db
        .prepare("UPDATE items SET draft_revision = ?2, updated_at = ?3 WHERE id = ?1")
        .bind(itemId, revision, updatedAt),
    ]);
  } catch (error) {
    // Lost a race. Explain it if the state shows why, otherwise report the original failure.
    const result = await checkState();
    if (result) return result;
    throw error;
  }
  return { revision, updatedAt };
}

/** Creates the item on its first save or publish. */
export function insertItem({ db }: Store, actor: Actor, itemId: string, at: string) {
  return db
    .prepare(
      `INSERT INTO items (id, workspace_id, created_by, created_at, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?4) ON CONFLICT (id) DO NOTHING`,
    )
    .bind(itemId, actor.workspaceId, actor.name, at);
}

const selectDraft = ({ db }: Store, itemId: string) =>
  db
    .prepare(
      `SELECT revision, base_version, title, summary, tags, fingerprint, updated_at, updated_by
       FROM drafts WHERE item_id = ?1`,
    )
    .bind(itemId);

export async function getDraft(store: Store, actor: Actor, itemId: string): Promise<DraftDetail> {
  await getItemState(store, actor, itemId);
  // Read at once, or a save in between would mix the title of one revision with the files of another.
  const [drafts, files] = await store.db.batch<unknown>([
    selectDraft(store, itemId),
    store.db
      .prepare(
        `SELECT f.kind, f.path, f.sha256, b.size, f.media_type
         FROM draft_files f JOIN blobs b ON b.sha256 = f.sha256
         WHERE f.item_id = ?1 ORDER BY f.kind, f.path`,
      )
      .bind(itemId),
  ]);
  const draft = drafts?.results[0] as DraftRow | undefined;
  if (!draft) throw new AppError("NOT_FOUND", `"${itemId}" has no draft`);
  return {
    itemId,
    revision: draft.revision,
    baseVersion: draft.base_version,
    title: draft.title,
    summary: draft.summary,
    tags: JSON.parse(draft.tags),
    fingerprint: draft.fingerprint,
    updatedAt: draft.updated_at,
    updatedBy: draft.updated_by,
    files: ((files?.results ?? []) as FileRow[]).map(toStoredFile),
  };
}

/** Reads the draft to publish, but only at the revision the caller reviewed. */
export async function getDraftContent(
  store: Store,
  actor: Actor,
  itemId: string,
  revision: number,
): Promise<VersionContent> {
  const draft = await getDraft(store, actor, itemId);
  if (draft.revision !== revision) {
    throw new AppError("DRAFT_CONFLICT", "The draft changed after it was reviewed", {
      currentRevision: draft.revision,
    });
  }
  const { title, summary, tags } = draft;
  const files = draft.files.map(({ kind, path, sha256 }) => ({ kind, path, sha256 }));
  return { title, summary, tags, files };
}
