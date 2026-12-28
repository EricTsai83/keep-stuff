import { createShareKey, NotPublished, type ShareInput, VersionConflict } from "@keepstuff/core";
import * as Effect from "effect/Effect";
import { run } from "./database.ts";
import { hasLaterSharing, journalSharing, tryJournal } from "./journal.ts";
import { type Actor, getItemState } from "./state.ts";

/**
 * Changes who can see an item. Widening access requires the version the author reviewed.
 * Going private never does, so a new version cannot get in the way of a withdrawal.
 */
export const setSharing = Effect.fn("setSharing")(function* (
  actor: Actor,
  itemId: string,
  input: ShareInput,
) {
  const { visibility } = input;
  const expectedVersion = input.visibility === "private" ? null : input.expectedVersion;
  // Going private discards the key and sharing again makes a new one, so withdrawn links stay
  // dead. Items that were public before keys existed have their ID here, which is no secret.
  const newKey = visibility === "private" ? null : createShareKey();

  const changes = yield* run(
    `UPDATE items
     SET visibility = ?3,
         public_id = CASE WHEN ?3 = 'private' OR visibility = 'private' OR public_id = id
                          THEN ?4 ELSE public_id END,
         sharing_revision = sharing_revision + 1
     WHERE id = ?1 AND workspace_id = ?2 AND deleted_at IS NULL AND visibility <> ?3
       AND (?5 IS NULL OR (latest_version > 0 AND latest_version = ?5))`,
    itemId,
    actor.workspaceId,
    visibility,
    newKey,
    expectedVersion,
  );

  const item = yield* getItemState(actor, itemId);
  if (changes === 0 && item.visibility !== visibility) {
    if (item.latest_version === 0) {
      return yield* new NotPublished({ message: "Publish a version before sharing" });
    }
    return yield* new VersionConflict({
      message: "A newer version was published. Review it first",
      details: { currentVersion: item.latest_version },
    });
  }

  // After D1 was restored, the item may be private here and shared in the journal. Then this is a
  // new decision, which the journal has to learn, or the rebuild would share the item again.
  if (changes === 0 && visibility === "private") {
    const { sharing_revision: revision } = item;
    if (yield* hasLaterSharing(itemId, revision)) {
      yield* run(
        `UPDATE items SET sharing_revision = sharing_revision + 1
         WHERE id = ?1 AND visibility = 'private' AND sharing_revision = ?2`,
        itemId,
        revision,
      );
    }
  }

  const journaled = yield* tryJournal("sharing", itemId, journalSharing(itemId));
  return {
    visibility: item.visibility,
    shareKey: item.public_id,
    latestVersion: item.latest_version,
    journalPending: !journaled,
  };
});

export type Sharing = Effect.Success<ReturnType<typeof setSharing>>;
