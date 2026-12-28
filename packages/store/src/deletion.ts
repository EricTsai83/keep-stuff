import { AppError, type DeleteItemInput, type DeletionEntry } from "@keepstuff/core";
import { journalDeletion, recordOf, removeItemJournal, tryJournal } from "./journal.ts";
import { type Actor, getItemState, now, type Store } from "./store.ts";

/** Private copies are kept this long after deletion, for manual rescue only. */
export const RETENTION_DAYS = 30;
const PURGE_BATCH = 20;

/** Withdraws an item and every version at once, provided the author saw its current state. */
export async function deleteItem(
  store: Store,
  actor: Actor,
  itemId: string,
  { expectedVersion, expectedDraftRevision }: DeleteItemInput,
): Promise<{ deletedAt: string; journalPending: boolean }> {
  const deletedAt = now();
  const { meta } = await store.db
    .prepare(
      `UPDATE items SET deleted_at = ?3, deleted_by = ?4
       WHERE id = ?1 AND workspace_id = ?2 AND deleted_at IS NULL
         AND latest_version = ?5 AND draft_revision = ?6`,
    )
    .bind(itemId, actor.workspaceId, deletedAt, actor.name, expectedVersion, expectedDraftRevision)
    .run();
  if (meta.changes === 0) {
    const item = await getItemState(store, actor, itemId);
    throw new AppError("VERSION_CONFLICT", "The item changed. Review it before deleting", {
      currentVersion: item.latest_version,
      currentRevision: item.draft_revision,
    });
  }
  const journaled = await tryJournal("deletion", itemId, () => journalDeletion(store, itemId));
  return { deletedAt, journalPending: !journaled };
}

export async function listDeletions({ db }: Store, actor: Actor): Promise<DeletionEntry[]> {
  const { results } = await db
    .prepare(
      `SELECT id, latest_version, deleted_at, deleted_by, purged_at FROM items
       WHERE workspace_id = ?1 AND deleted_at IS NOT NULL ORDER BY deleted_at`,
    )
    .bind(actor.workspaceId)
    .all<{
      id: string;
      latest_version: number;
      deleted_at: string;
      deleted_by: string;
      purged_at: string | null;
    }>();
  return results.map((row) => ({ record: recordOf.deletion(row), purgedAt: row.purged_at }));
}

/**
 * Erases the private copies of items deleted longer ago than the retention period. An item that
 * fails is left for the next run and does not hold up the others.
 */
export async function purgeDeletedItems(
  store: Store,
  at = Date.now(),
  /** Runs before each item, and throws if D1 is no longer the one that was asked. */
  confirm: () => Promise<void> = async () => {},
): Promise<{ purged: number; failed: number }> {
  const cutoff = new Date(at - RETENTION_DAYS * 24 * 60 * 60 * 1000).toISOString();
  const { results } = await store.db
    .prepare(
      `SELECT id FROM items
       WHERE deleted_at < ?1 AND purged_at IS NULL AND tombstoned_at IS NOT NULL
       ORDER BY deleted_at LIMIT ?2`,
    )
    .bind(cutoff, PURGE_BATCH)
    .all<{ id: string }>();

  let failed = 0;
  for (const { id } of results) {
    await confirm();
    try {
      await purgeItem(store, id);
    } catch (error) {
      failed++;
      console.error({ event: "purge_failed", itemId: id, error: String(error) });
    }
  }
  return { purged: results.length - failed, failed };
}

async function purgeItem(store: Store, itemId: string): Promise<void> {
  // R2 first: if this stops halfway, the row still says there is something left to purge.
  await removeItemJournal(store, itemId);
  await store.db.batch([
    ...["draft_files", "drafts", "version_files", "versions"].map((table) =>
      store.db.prepare(`DELETE FROM ${table} WHERE item_id = ?1`).bind(itemId),
    ),
    store.db.prepare("UPDATE items SET purged_at = ?2 WHERE id = ?1").bind(itemId, now()),
  ]);
}
