import {
  DraftConflict,
  type ExpectedSharing,
  Forbidden,
  fingerprint,
  type PublishInput,
  Unavailable,
  VersionConflict,
  type VersionContent,
} from "@keepstuff/core";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { JsonTexts, StoredTexts, TextOrNull } from "./columns.ts";
import { all, batch, first, sql } from "./database.ts";
import { getDraftContent, insertItem } from "./drafts.ts";
import { assertFilesReady, fileRows, usable } from "./files.ts";
import { getVersion } from "./items.ts";
import { journalVersion, tryJournal } from "./journal.ts";
import {
  type Actor,
  explainFailure,
  findItemState,
  findTags,
  getItemState,
  isAsSeen,
  LATEST_TAGS,
  now,
  overtaken,
  requireRoom,
  tagsOfItem,
} from "./state.ts";
import { CurrentTerms } from "./terms.ts";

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
      keepsTags: input.changesTags === false,
    });
  }
  const { draftRevision, expectedVersion } = input;
  const { content, changesTags } = yield* getDraftContent(actor, itemId, draftRevision);
  return yield* publishContent(actor, itemId, expectedVersion, content, {
    draftRevision,
    keepsTags: !changesTags,
    isRestored: false,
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
    keepsTags: true,
    isRestored: true,
  });
});

type PublishOptions = {
  draftRevision?: number | null;
  expectedSharing?: ExpectedSharing | null;
  /** The new version takes the tags that the item has by now, whatever the content says. */
  keepsTags?: boolean;
  /** Whether an old version comes back. Null leaves it to the files, title and summary. */
  isRestored?: boolean | null;
};

const publishContent = (...input: Parameters<typeof tryPublish>) =>
  Effect.retry(tryPublish(...input), {
    times: 3,
    while: (error) => error._tag === "UNAVAILABLE",
  });

/** Fails with UNAVAILABLE if the tags it was to keep were changed at the same time. */
const tryPublish = Effect.fn("publishContent")(function* (
  actor: Actor,
  itemId: string,
  expectedVersion: number,
  submitted: VersionContent,
  {
    draftRevision = null,
    expectedSharing = null,
    keepsTags = false,
    isRestored = null,
  }: PublishOptions = {},
) {
  const version = expectedVersion + 1;
  const terms = yield* CurrentTerms;
  if (terms.versions !== null && version > terms.versions) {
    const message = `A page of ${terms.holder.toLowerCase()} has at most ${terms.versions} versions`;
    return yield* new Forbidden({ message, details: { limit: "versions" } });
  }
  const kept = keepsTags ? yield* findTags(itemId) : null;
  const withTags = (tags: string): VersionContent => ({ ...submitted, tags: JSON.parse(tags) });
  const content = kept === null ? submitted : withTags(kept);
  const contentFingerprint = yield* fingerprint(content);

  /** Succeeds with the earlier result of a retry, and fails when the publish cannot go ahead. */
  const checkState = Effect.gen(function* () {
    const item = yield* findItemState(actor, itemId);
    const earlier = yield* findPublished(itemId, version);
    // The tags may have been changed since, and then a retry that keeps them would find others.
    const isRetry =
      earlier?.fingerprint === contentFingerprint ||
      (earlier &&
        keepsTags &&
        earlier.fingerprint === (yield* fingerprint(withTags(earlier.tags))));
    if (isRetry) {
      const journalPending = earlier.journaled_at === null && terms.guest === null;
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
    if (keepsTags && (yield* findTags(itemId)) !== kept) {
      const message = "The tags were changed at the same time. Try again";
      return yield* new Unavailable({ message });
    }
    if (!item) yield* requireRoom(actor);
    yield* assertFilesReady(content.files);
    return null;
  });

  const earlierResult = yield* checkState;
  if (earlierResult) return earlierResult;
  // The CLI brings an old version back by publishing it, often with the tags of today.
  const bringsBack = isRestored ?? (yield* repeatsEarlier(itemId, version, withTags));

  const isExpected = expectedSharing
    ? sql`i.sharing_revision = ${expectedSharing.revision}
                          AND i.visibility = ${expectedSharing.visibility}`
    : sql`true`;
  const publishedAt = yield* now;
  const retried = yield* batch([
    insertItem(actor, itemId, publishedAt, terms.pages),
    // An UPDATE that matches nothing would not stop the batch. This subquery is NULL when the
    // expectations no longer hold, which fails NOT NULL and rolls back every statement.
    sql`INSERT INTO versions (item_id, version, workspace_id, title, summary, tags, fingerprint,
                             published_by, published_at, is_restored)
       VALUES (${itemId}, ${version}, (SELECT i.workspace_id FROM items i
                        WHERE i.id = ${itemId} AND i.workspace_id = ${actor.workspaceId}
                          AND i.deleted_at IS NULL
                          AND i.latest_version = ${version} - 1
                          AND (${draftRevision} IS NULL OR i.draft_revision = ${draftRevision})
                          AND ${isExpected}
                          AND (${kept} IS NULL OR ${tagsOfItem(LATEST_TAGS)} = ${kept})),
               ${content.title}, ${content.summary}, ${JSON.stringify(content.tags)},
               ${contentFingerprint}, ${actor.name}, ${publishedAt}, ${Number(bringsBack)})`,
    sql`INSERT INTO version_files (item_id, version, kind, path, sha256, media_type)
       SELECT ${itemId}, ${version}, kind, path, sha256, media_type
       FROM (${fileRows(content.files, usable(terms))})`,
    sql`UPDATE items SET latest_version = ${version}, updated_at = ${publishedAt}
       WHERE id = ${itemId}`,
  ]).pipe(Effect.as(null), explainFailure(checkState));
  if (retried) return retried;

  const journaled = yield* tryJournal("version", itemId, journalVersion(itemId, version));
  const published: PublishedVersion = { version, publishedAt, journalPending: !journaled };
  return published;
});

/** Those with the same tags, which stay as they are stored for `withTags`. */
const AlikeRow = Schema.Struct({ tags: StoredTexts, fingerprints: JsonTexts });

/**
 * Tells whether there is an earlier version that differs in nothing but its tags. If that is so of
 * the draft too, the page of the draft is what was published.
 */
const repeatsEarlier = Effect.fnUntraced(function* (
  itemId: string,
  version: number,
  withTags: (tags: string) => VersionContent,
) {
  const isSame = (one: typeof AlikeRow.Type) =>
    Effect.map(fingerprint(withTags(one.tags)), (own) => one.fingerprints.includes(own));
  const draft = yield* first(
    AlikeRow,
    sql`SELECT tags, json_array(fingerprint) AS fingerprints FROM drafts WHERE item_id = ${itemId}`,
  );
  if (draft && (yield* isSame(draft))) return false;
  const earlier = yield* all(
    AlikeRow,
    sql`SELECT tags, json_group_array(fingerprint) AS fingerprints FROM versions
     WHERE item_id = ${itemId} AND version < ${version} GROUP BY tags`,
  );
  for (const one of earlier) if (yield* isSame(one)) return true;
  return false;
});

const PublishedRow = Schema.Struct({
  fingerprint: Schema.String,
  tags: StoredTexts,
  published_at: Schema.String,
  journaled_at: TextOrNull,
});

const findPublished = (itemId: string, version: number) =>
  first(
    PublishedRow,
    sql`SELECT fingerprint, tags, published_at, journaled_at FROM versions
     WHERE item_id = ${itemId} AND version = ${version}`,
  );
