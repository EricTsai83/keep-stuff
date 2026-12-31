import { type SetTagsInput, VersionConflict } from "@keepstuff/core";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import { batch } from "./database.ts";
import { getDraft, saveDraft } from "./drafts.ts";
import { getItem } from "./items.ts";
import { journalTags, tryJournal } from "./journal.ts";
import {
  type Actor,
  getItemState,
  LATEST_TAGS,
  laterChange,
  now,
  settleDraftTags,
  tagsOfItem,
} from "./state.ts";

/**
 * Changes the tags of an item without a new version, because they say where to find a page and not
 * what is on it. Readers are not told, and the item keeps its place in every list. As long as
 * nothing is published, the tags are those of the draft.
 */
export const setTags = Effect.fn("setTags")(function* (
  actor: Actor,
  itemId: string,
  { tags, expectedTags }: SetTagsInput,
) {
  const { latest_version } = yield* getItemState(actor, itemId);
  const wanted = JSON.stringify(tags);
  const expected = JSON.stringify(expectedTags);
  let failure: Option.Option<Effect.Error<ReturnType<typeof saveDraft>>> = Option.none();
  if (latest_version === 0) {
    const { title, summary, files, ...draft } = yield* getDraft(actor, itemId);
    if (JSON.stringify(draft.tags) === expected && expected !== wanted) {
      const input = {
        expectedRevision: draft.revision,
        baseVersion: draft.baseVersion,
        content: { title, summary, tags, files },
        savedAt: draft.updatedAt,
      };
      const saved = yield* Effect.result(saveDraft(actor, itemId, input, latest_version));
      failure = Result.getFailure(saved);
    }
  } else {
    yield* batch([
      [
        `UPDATE items AS i SET tags = ?3, tags_version = latest_version,
                               tags_changed_at = ${laterChange("?5")}
         WHERE i.id = ?1 AND i.workspace_id = ?2 AND i.deleted_at IS NULL
           AND ${tagsOfItem(LATEST_TAGS)} = ?4 AND ?3 <> ?4`,
        itemId,
        actor.workspaceId,
        wanted,
        expected,
        yield* now,
      ],
      settleDraftTags(itemId),
    ]);
  }
  const { item } = yield* getItem(actor, itemId);
  if (JSON.stringify(item.tags) !== wanted) {
    const isUnchanged = JSON.stringify(item.tags) === expected && item.latestVersion === 0;
    // Nobody was faster, so it failed for another reason.
    if (isUnchanged && Option.isSome(failure)) return yield* Effect.fail(failure.value);
    return yield* new VersionConflict({
      message: "The tags were changed in the meantime. Check them first",
      details: { currentVersion: item.latestVersion },
    });
  }
  return { journalPending: !(yield* tryJournal("tags", itemId, journalTags(itemId))) };
});
