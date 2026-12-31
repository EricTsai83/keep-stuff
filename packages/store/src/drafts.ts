import {
  DraftConflict,
  type DraftDetail,
  fingerprint,
  NotFound,
  type SaveDraftInput,
  type VersionContent,
} from "@keepstuff/core";
import * as Effect from "effect/Effect";
import { batch, first, type Statement } from "./database.ts";
import { assertFilesReady, type FileRow, fileRows, filesParameter, toStoredFile } from "./files.ts";
import {
  type Actor,
  explainFailure,
  findItemState,
  getItemState,
  LATEST_TAGS,
  now,
  tagsOfItem,
} from "./state.ts";

type DraftRow = {
  revision: number;
  base_version: number;
  title: string;
  summary: string;
  tags: string;
  fingerprint: string;
  updated_at: string;
  updated_by: string;
  changes_tags: number;
  keeps_other_tags: number;
};
/** Null while nothing is published. */
const TAGS_OF_ITEM = `(SELECT ${tagsOfItem(LATEST_TAGS)} FROM items i WHERE i.id = ?1)`;

/** Replaces the draft, unless someone else saved since the caller last read it. */
export const saveDraft = Effect.fn("saveDraft")(function* (
  actor: Actor,
  itemId: string,
  { expectedRevision, baseVersion, content, savedAt, changesTags }: SaveDraftInput,
  /** Saves nothing once the item has another latest version. */
  onlyAtVersion: number | null = null,
) {
  const contentFingerprint = yield* fingerprint(content);

  /** Succeeds with the earlier result of a retry, and fails when the draft cannot be saved. */
  const checkState = Effect.gen(function* () {
    const item = yield* findItemState(actor, itemId);
    const current = item?.draft_revision ?? 0;
    if (current === expectedRevision + 1) {
      const draft = yield* first<DraftRow>(...selectDraft(itemId));
      // An import may bring the same content from another time, which can mean something else.
      if (
        draft?.fingerprint === contentFingerprint &&
        !(changesTags && draft.keeps_other_tags) &&
        (savedAt === undefined || savedAt === draft.updated_at)
      ) {
        return { revision: draft.revision, updatedAt: draft.updated_at };
      }
    }
    if (current !== expectedRevision) {
      return yield* new DraftConflict({
        message: "The draft was saved by someone else",
        details: { currentRevision: current },
      });
    }
    yield* assertFilesReady(content.files);
    return null;
  });

  const earlierResult = yield* checkState;
  if (earlierResult) return earlierResult;

  const revision = expectedRevision + 1;
  const updatedAt = savedAt ?? (yield* now);
  return yield* batch([
    insertItem(actor, itemId, updatedAt),
    ["DELETE FROM draft_files WHERE item_id = ?1", itemId],
    // The subquery is NULL when the revision is stale, which fails NOT NULL and rolls back. The CLI
    // repeats the tags of the draft before, so those alone do not mean that the author wants them.
    [
      `INSERT INTO drafts (item_id, workspace_id, revision, base_version, title, summary, tags,
                           fingerprint, updated_by, updated_at, changes_tags)
       VALUES (?1, (SELECT workspace_id FROM items
                    WHERE id = ?1 AND workspace_id = ?2 AND deleted_at IS NULL
                      AND draft_revision = ?3 AND (?12 IS NULL OR latest_version = ?12)),
               ?3 + 1, ?4, ?5, ?6, ?7, ?8, ?9, ?10,
               ?11 IS NOT 0 AND ?7 IS NOT ${TAGS_OF_ITEM})
       ON CONFLICT (item_id) DO UPDATE SET
         workspace_id = excluded.workspace_id, revision = excluded.revision,
         base_version = excluded.base_version, title = excluded.title, summary = excluded.summary,
         tags = excluded.tags, fingerprint = excluded.fingerprint,
         updated_by = excluded.updated_by, updated_at = excluded.updated_at,
         changes_tags = excluded.tags IS NOT ${TAGS_OF_ITEM}
                        AND (?11 IS 1 OR changes_tags OR tags <> excluded.tags)`,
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
      changesTags === undefined ? null : Number(changesTags),
      onlyAtVersion,
    ],
    [
      `INSERT INTO draft_files (item_id, kind, path, sha256, media_type)
       SELECT ?1, kind, path, sha256, media_type FROM (${fileRows("?2")})`,
      itemId,
      filesParameter(content.files),
    ],
    [
      "UPDATE items SET draft_revision = ?2, updated_at = MAX(updated_at, ?3) WHERE id = ?1",
      itemId,
      revision,
      updatedAt,
    ],
  ]).pipe(Effect.as({ revision, updatedAt }), explainFailure(checkState));
});

/** Creates the item on its first save or publish. */
export const insertItem = (actor: Actor, itemId: string, at: string): Statement => [
  `INSERT INTO items (id, workspace_id, created_by, created_at, updated_at)
   VALUES (?1, ?2, ?3, ?4, ?4) ON CONFLICT (id) DO NOTHING`,
  itemId,
  actor.workspaceId,
  actor.name,
  at,
];

const selectDraft = (itemId: string): Statement => [
  `SELECT revision, base_version, title, summary, tags, fingerprint, updated_at, updated_by,
          changes_tags, changes_tags = 0 AND tags IS NOT ${TAGS_OF_ITEM} AS keeps_other_tags
   FROM drafts WHERE item_id = ?1`,
  itemId,
];

export const getDraft = Effect.fn("getDraft")(function* (actor: Actor, itemId: string) {
  yield* getItemState(actor, itemId);
  // Read at once, or a save in between would mix the title of one revision with the files of another.
  const [drafts, files] = yield* batch([
    selectDraft(itemId),
    [
      `SELECT f.kind, f.path, f.sha256, b.size, f.media_type
       FROM draft_files f JOIN blobs b ON b.sha256 = f.sha256
       WHERE f.item_id = ?1 ORDER BY f.kind, f.path`,
      itemId,
    ],
  ]);
  const draft = drafts?.[0] as DraftRow | undefined;
  if (!draft) return yield* new NotFound({ message: `"${itemId}" has no draft` });
  const detail: DraftDetail = {
    itemId,
    revision: draft.revision,
    baseVersion: draft.base_version,
    title: draft.title,
    summary: draft.summary,
    tags: JSON.parse(draft.tags),
    fingerprint: draft.fingerprint,
    updatedAt: draft.updated_at,
    updatedBy: draft.updated_by,
    changesTags: draft.changes_tags === 1,
    files: ((files ?? []) as FileRow[]).map(toStoredFile),
  };
  return detail;
});

/** Reads the draft to publish, but only at the revision the caller reviewed. */
export const getDraftContent = Effect.fn("getDraftContent")(function* (
  actor: Actor,
  itemId: string,
  revision: number,
) {
  const draft = yield* getDraft(actor, itemId);
  if (draft.revision !== revision) {
    return yield* new DraftConflict({
      message: "The draft changed after it was reviewed",
      details: { currentRevision: draft.revision },
    });
  }
  const { title, summary, tags } = draft;
  const files = draft.files.map(({ kind, path, sha256 }) => ({ kind, path, sha256 }));
  return { title, summary, tags, files } satisfies VersionContent;
});
