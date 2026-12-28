import { AppError, createShareKey, type ShareInput, type Visibility } from "@keepstuff/core";
import { journalSharing, tryJournal } from "./journal.ts";
import { type Actor, getItemState, type Store } from "./store.ts";

export type Sharing = {
  visibility: Visibility;
  shareKey: string | null;
  latestVersion: number;
  journalPending: boolean;
};

/**
 * Changes who can see an item. Widening access requires the version the author reviewed.
 * Going private never does, so a new version cannot get in the way of a withdrawal.
 */
export async function setSharing(
  store: Store,
  actor: Actor,
  itemId: string,
  input: ShareInput,
): Promise<Sharing> {
  const { visibility } = input;
  const expectedVersion = input.visibility === "private" ? null : input.expectedVersion;
  // Going private discards the key and sharing again makes a new one, so withdrawn links stay
  // dead. Items that were public before keys existed have their ID here, which is no secret.
  const newKey = visibility === "private" ? null : createShareKey();

  const { meta } = await store.db
    .prepare(
      `UPDATE items
       SET visibility = ?3,
           public_id = CASE WHEN ?3 = 'private' OR visibility = 'private' OR public_id = id
                            THEN ?4 ELSE public_id END,
           sharing_revision = sharing_revision + 1
       WHERE id = ?1 AND workspace_id = ?2 AND deleted_at IS NULL AND visibility <> ?3
         AND (?5 IS NULL OR (latest_version > 0 AND latest_version = ?5))`,
    )
    .bind(itemId, actor.workspaceId, visibility, newKey, expectedVersion)
    .run();

  const item = await getItemState(store, actor, itemId);
  if (meta.changes === 0 && item.visibility !== visibility) {
    if (item.latest_version === 0) {
      throw new AppError("NOT_PUBLISHED", "Publish a version before sharing");
    }
    throw new AppError("VERSION_CONFLICT", "A newer version was published. Review it first", {
      currentVersion: item.latest_version,
    });
  }

  const journaled = await tryJournal("sharing", itemId, () => journalSharing(store, itemId));
  return {
    visibility: item.visibility,
    shareKey: item.public_id,
    latestVersion: item.latest_version,
    journalPending: !journaled,
  };
}
