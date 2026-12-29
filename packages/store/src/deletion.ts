import { type DeleteItemInput, type DeletionEntry, VersionConflict } from "@keepstuff/core";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import { all, batch, run, type Statement } from "./database.ts";
import { journalDeletion, recordOf, removeItemJournal, tryJournal } from "./journal.ts";
import { type Actor, getItemState, now } from "./state.ts";
import { confirmCleanup, isLatestCleanup, startCleanup } from "./system-state.ts";

/** Private copies are kept this long after deletion, for manual rescue only. */
export const RETENTION_DAYS = 30;
const PURGE_BATCH = 20;

/** Withdraws an item and every version at once, provided the author saw its current state. */
export const deleteItem = Effect.fn("deleteItem")(function* (
  actor: Actor,
  itemId: string,
  { expectedVersion, expectedDraftRevision }: DeleteItemInput,
) {
  const deletedAt = yield* now;
  const changes = yield* run(
    `UPDATE items SET deleted_at = ?3, deleted_by = ?4
     WHERE id = ?1 AND workspace_id = ?2 AND deleted_at IS NULL
       AND latest_version = ?5 AND draft_revision = ?6`,
    itemId,
    actor.workspaceId,
    deletedAt,
    actor.name,
    expectedVersion,
    expectedDraftRevision,
  );
  if (changes === 0) {
    const item = yield* getItemState(actor, itemId);
    return yield* new VersionConflict({
      message: "The item changed. Review it before deleting",
      details: { currentVersion: item.latest_version, currentRevision: item.draft_revision },
    });
  }
  const journaled = yield* tryJournal("deletion", itemId, journalDeletion(itemId));
  return { deletedAt, journalPending: !journaled };
});

export const listDeletions = Effect.fn("listDeletions")(function* (actor: Actor) {
  const rows = yield* all<{
    id: string;
    latest_version: number;
    deleted_at: string;
    deleted_by: string;
    purged_at: string | null;
  }>(
    `SELECT id, latest_version, deleted_at, deleted_by, purged_at FROM items
     WHERE workspace_id = ?1 AND deleted_at IS NOT NULL ORDER BY deleted_at`,
    actor.workspaceId,
  );
  return rows.map(
    (row): DeletionEntry => ({ record: recordOf.deletion(row), purgedAt: row.purged_at }),
  );
});

/**
 * Erases the private copies of items deleted longer ago than the retention period. An item that
 * fails is left for the next run and does not hold up the others.
 */
export const purgeDeletedItems = Effect.fn("purgeDeletedItems")(function* (
  at?: number,
  partOf?: string,
) {
  const cleanup = partOf ?? (yield* startCleanup);
  const time = at ?? (yield* Clock.currentTimeMillis);
  const cutoff = new Date(time - RETENTION_DAYS * 24 * 60 * 60 * 1000).toISOString();
  const expired = yield* all<{ id: string }>(
    `SELECT id FROM items
     WHERE deleted_at < ?1 AND purged_at IS NULL AND tombstoned_at IS NOT NULL
     ORDER BY deleted_at LIMIT ?2`,
    cutoff,
    PURGE_BATCH,
  );

  let failed = 0;
  for (const { id } of expired) {
    yield* confirmCleanup(cleanup);
    yield* purgeItem(id, cleanup).pipe(
      Effect.catchCause(
        Effect.fnUntraced(function* (cause) {
          yield* confirmCleanup(cleanup); // Once that fails, it is over for the others as well.
          failed++;
          yield* Console.error({ event: "purge_failed", itemId: id, error: Cause.pretty(cause) });
        }),
      ),
    );
  }
  return { purged: expired.length - failed, failed };
});

const purgeItem = Effect.fn("purgeItem")(function* (itemId: string, cleanup: string) {
  // R2 first: if this stops halfway, the row still says there is something left to purge.
  yield* removeItemJournal(itemId, cleanup);
  yield* batch([
    ...["draft_files", "drafts", "version_files", "versions"].map(
      (table): Statement => [
        `DELETE FROM ${table} WHERE item_id = ?1 AND ${isLatestCleanup("?2")}`,
        itemId,
        cleanup,
      ],
    ),
    [
      `UPDATE items SET purged_at = ?3 WHERE id = ?1 AND ${isLatestCleanup("?2")}`,
      itemId,
      cleanup,
      yield* now,
    ],
  ]);
  yield* confirmCleanup(cleanup); // Otherwise, nothing of that has happened.
});
