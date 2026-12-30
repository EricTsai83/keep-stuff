import {
  createShareKey,
  NotPublished,
  type ShareInput,
  Unavailable,
  VersionConflict,
} from "@keepstuff/core";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { first } from "./database.ts";
import {
  attemptJournal,
  confirmSharing,
  isSameAccess,
  journalSharing,
  type SharingDecision,
  tryJournal,
} from "./journal.ts";
import { type Actor, getItemState, type ItemState } from "./state.ts";

/**
 * Changes who can see an item. Sharing requires the version the author reviewed, that nothing
 * was decided about sharing since then if the author says what they saw, and that the decision
 * before is in the journal, also if fewer people can see the item then. Going private requires none
 * of that, so nothing can get in the way of a withdrawal.
 */
export const setSharing = Effect.fn("setSharing")(function* (
  actor: Actor,
  itemId: string,
  input: ShareInput,
) {
  const { visibility } = input;
  const expectedVersion = input.visibility === "private" ? null : input.expectedVersion;
  const before = yield* getItemState(actor, itemId);
  const seen = input.visibility === "private" ? undefined : input.expectedSharing;
  // The write below only counts as long as this is still so.
  const isSeen =
    seen?.revision === before.sharing_revision && seen.visibility === before.visibility;
  if (seen && !isSeen && visibility !== before.visibility) {
    return yield* overtaken(before);
  }
  let written = yield* changeSharing(actor, itemId, input, before);
  if (!written && before.visibility !== visibility && isPending(before)) {
    // The journal tells whether D1 went back in time, but only as long as a single decision is
    // open. Two in a row could pass over a withdrawal that D1 has forgotten, and revive its link.
    const write = journalSharing(itemId, before);
    const recorded = Option.getOrNull(yield* attemptJournal("sharing", itemId, write));
    if (recorded !== null) {
      const last = { ...before, sharing_revision: recorded };
      written = yield* changeSharing(actor, itemId, input, last);
    }
  }
  const item = yield* getItemState(actor, itemId);
  if (!written && item.visibility !== visibility) {
    if (item.latest_version === 0) {
      return yield* new NotPublished({ message: "Publish a version before sharing" });
    }
    if (item.latest_version !== expectedVersion) {
      return yield* new VersionConflict({
        message: "A newer version was published. Review it first",
        details: { currentVersion: item.latest_version },
      });
    }
    if (isLaterDecision(item, before)) return yield* overtaken(item);
    const message = "The last change of the sharing is still being recorded. Try again";
    return yield* new Unavailable({ message });
  }

  // Another decision may have come since. It must not pass for the one of this request.
  const decision = written ?? item;
  const journaled = yield* tryJournal("sharing", itemId, confirmSharing(itemId, decision));
  // Whoever shares has to know that it did not last. A withdrawal has nothing to fear from that.
  if (visibility !== "private") {
    const current = yield* getItemState(actor, itemId);
    const isOver = current.sharing_revision > decision.sharing_revision;
    if (isOver || !isSameAccess(decision, current)) return yield* overtaken(current);
  }
  return {
    visibility: item.visibility,
    shareKey: item.public_id,
    latestVersion: item.latest_version,
    journalPending: !journaled,
  };
});

const isPending = (item: ItemState) => item.sharing_revision > item.sharing_journaled;
/** The number alone can also stay or go down, when the journal turns out to be ahead of D1. */
const isLaterDecision = (item: ItemState, before: ItemState) =>
  item.sharing_revision > before.sharing_revision || !isSameAccess(item, before);
/** Not UNAVAILABLE, which asks for the same request again. That would undo the later decision. */
const overtaken = (item: ItemState) =>
  new VersionConflict({
    message: "The sharing was changed in the meantime. Check it first",
    details: { currentVersion: item.latest_version },
  });

/**
 * A withdrawal always counts, also of what is private already. After D1 was restored, the journal
 * may still share the item, and it would come back with a rebuild.
 *
 * Anything else changes nothing unless `last` still is the last decision. What the owner has
 * decided since the request to share read the item is later than that request. Returns the decision
 * that was written, or null.
 */
const changeSharing = (actor: Actor, itemId: string, input: ShareInput, last: SharingDecision) => {
  const { visibility } = input;
  return first<SharingDecision>(
    `UPDATE items
     SET visibility = ?3,
         public_id = CASE WHEN ?3 = 'private' OR visibility = 'private' OR public_id = id
                          THEN ?4 ELSE public_id END,
         sharing_revision = sharing_revision + 1
     WHERE id = ?1 AND workspace_id = ?2 AND deleted_at IS NULL
       AND (?3 = 'private' OR (visibility <> ?3 AND sharing_revision = ?6 AND visibility = ?7
                               AND public_id IS ?8
                               AND sharing_revision <= sharing_journaled
                               AND latest_version > 0 AND latest_version = ?5))
     RETURNING sharing_revision, visibility, public_id`,
    itemId,
    actor.workspaceId,
    visibility,
    // Going private discards the key and sharing again makes a new one, so withdrawn links stay
    // dead. Items that were public before keys existed have their ID here, which is no secret.
    visibility === "private" ? null : createShareKey(),
    input.visibility === "private" ? null : input.expectedVersion,
    last.sharing_revision,
    last.visibility,
    last.public_id,
  );
};

export type Sharing = Effect.Success<ReturnType<typeof setSharing>>;
