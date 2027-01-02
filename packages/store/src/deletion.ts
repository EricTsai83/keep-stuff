import { type DeleteItemInput, type DeletionEntry, VersionConflict } from "@keepstuff/core";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { IdRow, TextOrNull } from "./columns.ts";
import { all, batch, join, raw, type Sql, sql } from "./database.ts";
import {
  DeletionRow,
  journalDeletion,
  recordOf,
  removeItemJournal,
  tryJournal,
} from "./journal.ts";
import { type Actor, getItemState, now, OWNER } from "./state.ts";
import { cleanupBatch, confirmCleanup, startCleanup } from "./system-state.ts";
import { CurrentTerms } from "./terms.ts";
import { retryOutages } from "./transient.ts";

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
  const { guest } = yield* CurrentTerms;
  const [deleted] = yield* batch([
    sql`UPDATE items SET deleted_at = ${deletedAt}, deleted_by = ${actor.name}
       WHERE id = ${itemId} AND workspace_id = ${actor.workspaceId} AND deleted_at IS NULL
         AND latest_version = ${expectedVersion} AND draft_revision = ${expectedDraftRevision}
       RETURNING id`,
    // The item itself stays, so that its ID is not used again.
    ...(guest === null ? [] : eraseDeleted(actor, itemId)),
  ]);
  if (!deleted?.length) {
    const item = yield* getItemState(actor, itemId);
    return yield* new VersionConflict({
      message: "The item changed. Review it before deleting",
      details: { currentVersion: item.latest_version, currentRevision: item.draft_revision },
    });
  }
  const journaled = yield* tryJournal("deletion", itemId, journalDeletion(itemId));
  return { deletedAt, journalPending: !journaled };
});

const DeletedRow = Schema.Struct({ ...DeletionRow.fields, purged_at: TextOrNull });

export const listDeletions = Effect.fn("listDeletions")(function* (actor: Actor) {
  const rows = yield* all(
    DeletedRow,

    sql`SELECT id, latest_version, deleted_at, deleted_by, purged_at FROM items
     WHERE workspace_id = ${actor.workspaceId} AND deleted_at IS NOT NULL ORDER BY deleted_at`,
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
  const cleanup = partOf ?? crypto.randomUUID();
  if (!partOf) yield* startCleanup(cleanup);
  const time = at ?? (yield* Clock.currentTimeMillis);
  const cutoff = new Date(time - RETENTION_DAYS * 24 * 60 * 60 * 1000).toISOString();
  const expired = yield* all(
    IdRow,

    sql`SELECT id FROM items
     WHERE workspace_id = ${OWNER} AND deleted_at < ${cutoff} AND purged_at IS NULL
       AND tombstoned_at IS NOT NULL
     ORDER BY deleted_at LIMIT ${PURGE_BATCH}`,
  );

  let failed = 0;
  for (const { id } of expired) {
    yield* confirmCleanup(cleanup);
    // Only once, because there may be many, and Cloudflare stops a run that takes too long.
    yield* retryOutages(purgeItem(id, cleanup), 1).pipe(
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

const CONTENT = ["draft_files", "drafts", "version_files", "versions"];

/**
 * What happens to an item of a guest right after it was deleted. Nothing if it was not, or if it is
 * not theirs. The files that only this item used go with the next clean-up.
 */
const eraseDeleted = (actor: Actor, itemId: string) => {
  const { workspaceId } = actor;
  const isDeleted = sql`EXISTS (SELECT 1 FROM items
    WHERE id = ${itemId} AND workspace_id = ${workspaceId} AND deleted_at IS NOT NULL)`;
  const uses = (item: Sql) =>
    join(
      ["version_files", "draft_files"].map(
        (table) => sql`SELECT f.sha256 FROM ${raw(table)} f JOIN items i ON i.id = f.item_id
          WHERE i.workspace_id = ${workspaceId} AND i.id ${item}`,
      ),
      " UNION ",
    );
  return [
    sql`DELETE FROM guest_files WHERE workspace_id = ${workspaceId} AND ${isDeleted}
       AND sha256 IN (${uses(sql`= ${itemId}`)}) AND sha256 NOT IN (${uses(sql`<> ${itemId}`)})`,
    ...CONTENT.map(
      (table) => sql`DELETE FROM ${raw(table)} WHERE item_id = ${itemId} AND ${isDeleted}`,
    ),
  ];
};

const eraseContent = (itemId: string) =>
  CONTENT.map((table) => sql`DELETE FROM ${raw(table)} WHERE item_id = ${itemId}`);

const purgeItem = Effect.fn("purgeItem")(function* (itemId: string, cleanup: string) {
  // R2 first: if this stops halfway, the row still says there is something left to purge.
  yield* removeItemJournal(itemId, cleanup);
  yield* cleanupBatch(cleanup, [
    ...eraseContent(itemId),
    sql`UPDATE items SET purged_at = ${yield* now}, tags = NULL, tags_version = NULL,
                        tags_changed_at = NULL,
                        tags_journaled_at = NULL WHERE id = ${itemId}`,
  ]);
});
