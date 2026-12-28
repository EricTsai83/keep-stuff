import { AppError, fingerprint, type PublishInput, type VersionContent } from "@keepstuff/core";
import { getDraftContent, insertItem } from "./drafts.ts";
import { assertFilesReady, fileRows, filesParameter } from "./files.ts";
import { getVersion } from "./items.ts";
import { journalVersion, tryJournal } from "./journal.ts";
import { type Actor, findItemState, getItemState, now, type Store } from "./store.ts";

export type PublishedVersion = { version: number; publishedAt: string; journalPending: boolean };

/**
 * Adds a version. The database transaction is the publish: once it commits, readers of a shared
 * item see the new version. Sending the same content again returns the original result.
 */
export async function publishVersion(
  store: Store,
  actor: Actor,
  itemId: string,
  input: PublishInput,
): Promise<PublishedVersion> {
  if ("content" in input) {
    return publishContent(store, actor, itemId, input.expectedVersion, input.content);
  }
  const { draftRevision, expectedVersion } = input;
  const content = await getDraftContent(store, actor, itemId, draftRevision);
  return publishContent(store, actor, itemId, expectedVersion, content, draftRevision);
}

/** Publishes an old version's content again as the newest version. */
export async function restoreVersion(
  store: Store,
  actor: Actor,
  itemId: string,
  version: number,
  expectedVersion: number,
): Promise<PublishedVersion> {
  await getItemState(store, actor, itemId);
  const { title, summary, tags, files } = await getVersion(store, actor, itemId, version);
  return publishContent(store, actor, itemId, expectedVersion, { title, summary, tags, files });
}

async function publishContent(
  store: Store,
  actor: Actor,
  itemId: string,
  expectedVersion: number,
  content: VersionContent,
  draftRevision: number | null = null,
): Promise<PublishedVersion> {
  const version = expectedVersion + 1;
  const contentFingerprint = await fingerprint(content);

  /** Returns the earlier result of a retry, throws when the publish cannot go ahead. */
  const checkState = async (): Promise<PublishedVersion | null> => {
    const item = await findItemState(store, actor, itemId);
    const earlier = await findPublished(store, itemId, version);
    if (earlier?.fingerprint === contentFingerprint) {
      const journalPending = earlier.journaled_at === null;
      return { version, publishedAt: earlier.published_at, journalPending };
    }
    const currentVersion = item?.latest_version ?? 0;
    if (currentVersion !== expectedVersion) {
      throw new AppError(
        "VERSION_CONFLICT",
        `Expected version ${expectedVersion}, but the latest version is ${currentVersion}`,
        { currentVersion },
      );
    }
    if (draftRevision !== null && item?.draft_revision !== draftRevision) {
      throw new AppError("DRAFT_CONFLICT", "The draft changed after it was reviewed", {
        currentRevision: item?.draft_revision ?? 0,
      });
    }
    await assertFilesReady(store, content.files);
    return null;
  };

  const earlierResult = await checkState();
  if (earlierResult) return earlierResult;

  const publishedAt = now();
  try {
    await store.db.batch([
      insertItem(store, actor, itemId, publishedAt),
      // An UPDATE that matches nothing would not stop the batch. This subquery is NULL when the
      // expectations no longer hold, which fails NOT NULL and rolls back every statement.
      store.db
        .prepare(
          `INSERT INTO versions (item_id, version, workspace_id, title, summary, tags, fingerprint,
                                 published_by, published_at)
           VALUES (?1, ?2, (SELECT workspace_id FROM items
                            WHERE id = ?1 AND workspace_id = ?3 AND deleted_at IS NULL
                              AND latest_version = ?2 - 1
                              AND (?4 IS NULL OR draft_revision = ?4)),
                   ?5, ?6, ?7, ?8, ?9, ?10)`,
        )
        .bind(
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
        ),
      store.db
        .prepare(
          `INSERT INTO version_files (item_id, version, kind, path, sha256, media_type)
           SELECT ?1, ?2, kind, path, sha256, media_type FROM (${fileRows("?3")})`,
        )
        .bind(itemId, version, filesParameter(content.files)),
      store.db
        .prepare("UPDATE items SET latest_version = ?2, updated_at = ?3 WHERE id = ?1")
        .bind(itemId, version, publishedAt),
    ]);
  } catch (error) {
    // Lost a race. Explain it if the state shows why, otherwise report the original failure.
    const result = await checkState();
    if (result) return result;
    throw error;
  }

  const journaled = await tryJournal("version", itemId, () =>
    journalVersion(store, itemId, version),
  );
  return { version, publishedAt, journalPending: !journaled };
}

function findPublished({ db }: Store, itemId: string, version: number) {
  return db
    .prepare(
      `SELECT fingerprint, published_at, journaled_at FROM versions
       WHERE item_id = ?1 AND version = ?2`,
    )
    .bind(itemId, version)
    .first<{ fingerprint: string; published_at: string; journaled_at: string | null }>();
}
