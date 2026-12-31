import {
  DraftConflict,
  type ExpectedSharing,
  fingerprint,
  type PublishInput,
  VersionConflict,
  type VersionContent,
} from "@keepstuff/core";
import * as Effect from "effect/Effect";
import { batch, first, type Statement } from "./database.ts";
import { getDraftContent, insertItem } from "./drafts.ts";
import { assertFilesReady, fileRows, filesParameter } from "./files.ts";
import { getVersion } from "./items.ts";
import { journalTags, journalVersion, tryJournal } from "./journal.ts";
import {
  type Actor,
  explainFailure,
  findItemState,
  getItemState,
  isAsSeen,
  LATEST_TAGS,
  laterChange,
  now,
  overtaken,
  settleDraftTags,
  tagsOfItem,
} from "./state.ts";

export type PublishedVersion = { version: number; publishedAt: string; journalPending: boolean };

/**
 * Adds a version. The database transaction is the publish: once it commits, readers of a shared
 * item see the new version. Sending the same content again returns the original result.
 */
export const publishVersion = Effect.fn("publishVersion")(function* (
  actor: Actor,
  itemId: string,
  input: PublishInput,
) {
  if ("content" in input) {
    return yield* publishContent(actor, itemId, input.expectedVersion, input.content, {
      keepsTags: input.changesTags === false ? "TRUE" : null,
    });
  }
  const { draftRevision, expectedVersion } = input;
  const content = yield* getDraftContent(actor, itemId, draftRevision);
  return yield* publishContent(actor, itemId, expectedVersion, content, {
    draftRevision,
    keepsTags: "EXISTS (SELECT 1 FROM drafts WHERE item_id = ?1 AND changes_tags = 0)",
  });
});

/** Publishes an old version's content again as the newest version. The tags stay as they are. */
export const restoreVersion = Effect.fn("restoreVersion")(function* (
  actor: Actor,
  itemId: string,
  version: number,
  expectedVersion: number,
  expectedSharing: ExpectedSharing | null = null,
) {
  yield* getItemState(actor, itemId);
  const { title, summary, tags, files } = yield* getVersion(actor, itemId, version);
  const content = { title, summary, tags, files };
  return yield* publishContent(actor, itemId, expectedVersion, content, {
    expectedSharing,
    keepsTags: "TRUE",
  });
});

type PublishOptions = {
  draftRevision?: number | null;
  expectedSharing?: ExpectedSharing | null;
  /** SQL that tells whether the item keeps its tags, whatever the content says. */
  keepsTags?: string | null;
};

/**
 * Keeps the tags of an item, if those of its new version are others. The version itself stays what
 * the author has reviewed. Comes before the item gets its new version number.
 */
const keepTags = (itemId: string, version: number, at: string, condition: string): Statement => [
  `UPDATE items AS i SET tags = ${tagsOfItem(LATEST_TAGS)}, tags_version = ?2,
                         tags_changed_at = ${laterChange("?3")}
   WHERE i.id = ?1 AND ${condition}
     AND ${tagsOfItem(LATEST_TAGS)} <> (SELECT tags FROM versions WHERE item_id = ?1 AND version = ?2)`,
  itemId,
  version,
  at,
];

const publishContent = Effect.fn("publishContent")(function* (
  actor: Actor,
  itemId: string,
  expectedVersion: number,
  content: VersionContent,
  { draftRevision = null, expectedSharing = null, keepsTags = null }: PublishOptions = {},
) {
  const version = expectedVersion + 1;
  const contentFingerprint = yield* fingerprint(content);

  /** Succeeds with the earlier result of a retry, and fails when the publish cannot go ahead. */
  const checkState = Effect.gen(function* () {
    const item = yield* findItemState(actor, itemId);
    const earlier = yield* findPublished(itemId, version);
    if (earlier?.fingerprint === contentFingerprint) {
      const journalPending = earlier.is_journaled === 0;
      const original: PublishedVersion = {
        version,
        publishedAt: earlier.published_at,
        journalPending,
      };
      return original;
    }
    const currentVersion = item?.latest_version ?? 0;
    if (currentVersion !== expectedVersion) {
      return yield* new VersionConflict({
        message: `Expected version ${expectedVersion}, but the latest version is ${currentVersion}`,
        details: { currentVersion },
      });
    }
    if (draftRevision !== null && item?.draft_revision !== draftRevision) {
      return yield* new DraftConflict({
        message: "The draft changed after it was reviewed",
        details: { currentRevision: item?.draft_revision ?? 0 },
      });
    }
    if (item && expectedSharing && !isAsSeen(item, expectedSharing)) return yield* overtaken(item);
    yield* assertFilesReady(content.files);
    return null;
  });

  const earlierResult = yield* checkState;
  if (earlierResult) return earlierResult;

  const publishedAt = yield* now;
  const retried = yield* batch([
    insertItem(actor, itemId, publishedAt),
    // An UPDATE that matches nothing would not stop the batch. This subquery is NULL when the
    // expectations no longer hold, which fails NOT NULL and rolls back every statement.
    [
      `INSERT INTO versions (item_id, version, workspace_id, title, summary, tags, fingerprint,
                             published_by, published_at)
       VALUES (?1, ?2, (SELECT workspace_id FROM items
                        WHERE id = ?1 AND workspace_id = ?3 AND deleted_at IS NULL
                          AND latest_version = ?2 - 1
                          AND (?4 IS NULL OR draft_revision = ?4)
                          AND (?11 IS NULL OR (sharing_revision = ?11 AND visibility = ?12))),
               ?5, ?6, ?7, ?8, ?9, ?10)`,
      itemId,
      version,
      actor.workspaceId,
      draftRevision,
      content.title,
      content.summary,
      JSON.stringify(content.tags),
      contentFingerprint,
      actor.name,
      publishedAt,
      expectedSharing?.revision ?? null,
      expectedSharing?.visibility ?? null,
    ],
    [
      `INSERT INTO version_files (item_id, version, kind, path, sha256, media_type)
       SELECT ?1, ?2, kind, path, sha256, media_type FROM (${fileRows("?3")})`,
      itemId,
      version,
      filesParameter(content.files),
    ],
    ...(keepsTags ? [keepTags(itemId, version, publishedAt, keepsTags)] : []),
    [
      "UPDATE items SET latest_version = ?2, updated_at = ?3 WHERE id = ?1",
      itemId,
      version,
      publishedAt,
    ],
    settleDraftTags(itemId),
  ]).pipe(Effect.as(null), explainFailure(checkState));
  if (retried) return retried;

  const hasVersion = yield* tryJournal("version", itemId, journalVersion(itemId, version));
  const hasTags = !keepsTags || (yield* tryJournal("tags", itemId, journalTags(itemId)));
  const journaled = hasVersion && hasTags;
  const published: PublishedVersion = { version, publishedAt, journalPending: !journaled };
  return published;
});

const findPublished = (itemId: string, version: number) =>
  first<{ fingerprint: string; published_at: string; is_journaled: number }>(
    `SELECT fingerprint, published_at,
            journaled_at IS NOT NULL AND NOT EXISTS (
              SELECT 1 FROM items WHERE id = ?1 AND tags_version = ?2
                AND tags_changed_at IS NOT tags_journaled_at) AS is_journaled
     FROM versions
     WHERE item_id = ?1 AND version = ?2`,
    itemId,
    version,
  );
