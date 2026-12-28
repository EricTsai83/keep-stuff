import { AppError } from "@keepstuff/core";

/** The two places KeepStuff keeps data: records in D1 and files in R2. */
export type Store = { db: D1Database; bucket: R2Bucket };

/** Who performs a write, and in which workspace. */
export type Actor = { workspaceId: string; name: string };

export const now = () => new Date().toISOString();

export type ItemState = {
  workspace_id: string;
  /** The share key. The column is older than the name. */
  public_id: string | null;
  visibility: "private" | "link" | "public";
  sharing_revision: number;
  latest_version: number;
  draft_revision: number;
  deleted_at: string | null;
};

const ITEM_STATE = `
  SELECT workspace_id, public_id, visibility, sharing_revision, latest_version, draft_revision,
         deleted_at
  FROM items WHERE id = ?1`;

/** Reads an item for writing. An unknown item is null, a deleted or foreign one throws. */
export async function findItemState(
  { db }: Store,
  actor: Actor,
  itemId: string,
): Promise<ItemState | null> {
  const item = await db.prepare(ITEM_STATE).bind(itemId).first<ItemState>();
  if (!item) return null;
  if (item.workspace_id !== actor.workspaceId) {
    throw new AppError("FORBIDDEN", `The ID "${itemId}" is not available`);
  }
  if (item.deleted_at) {
    throw new AppError("ITEM_DELETED", `"${itemId}" was deleted and its ID cannot be reused`);
  }
  return item;
}

export async function getItemState(store: Store, actor: Actor, itemId: string): Promise<ItemState> {
  const item = await findItemState(store, actor, itemId);
  if (!item) throw new AppError("NOT_FOUND", `"${itemId}" does not exist`);
  return item;
}
