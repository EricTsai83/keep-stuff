import {
  type ExpectedSharing,
  Forbidden,
  ItemDeleted,
  NotFound,
  VersionConflict,
  type Visibility,
} from "@keepstuff/core";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { first } from "./database.ts";

/** Who performs a write, and in which workspace. */
export type Actor = { readonly workspaceId: string; readonly name: string };

/** The records and files do not fit together, or changed under a write that relies on them. */
export class StoreFault extends Schema.TaggedError<StoreFault>()("StoreFault", {
  message: Schema.String,
}) {}

export const now = Effect.map(Clock.currentTimeMillis, (time) => new Date(time).toISOString());

export type ItemState = {
  workspace_id: string;
  /** The share key. The column is older than the name. */
  public_id: string | null;
  visibility: Visibility;
  sharing_revision: number;
  /** The last revision that the journal is known to have. */
  sharing_journaled: number;
  latest_version: number;
  draft_revision: number;
  deleted_at: string | null;
};

/**
 * SQL for the tags of a published item `i`: what the owner changed them to since its latest version,
 * or else those of that version. `latest` is the tags of the latter.
 */
export const tagsOfItem = (latest: string) =>
  `COALESCE(CASE WHEN i.tags_version = i.latest_version THEN i.tags END, ${latest})`;
export const LATEST_TAGS = `(SELECT v.tags FROM versions v
  WHERE v.item_id = i.id AND v.version = i.latest_version)`;

/**
 * SQL that tells whether version ?2 of item ?1 only repeats an earlier one. That is how the CLI
 * brings back an old version, and all that is known of versions from before it was noted.
 */
export const repeatsEarlier = (fingerprint: string) => `EXISTS (
  SELECT 1 FROM versions earlier
  WHERE earlier.item_id = ?1 AND earlier.version < ?2 AND earlier.fingerprint = ${fingerprint})`;

/** Null while nothing is published. */
export const findTags = (itemId: string) =>
  Effect.map(
    first<{ tags: string | null }>(
      `SELECT ${tagsOfItem(LATEST_TAGS)} AS tags FROM items i WHERE i.id = ?1`,
      itemId,
    ),
    (row) => row?.tags ?? null,
  );

/**
 * SQL for the time of a change of the tags. The journal keeps the latest one, so each has to be
 * later than the one before, whatever the clock says.
 */
export const laterChange = (time: string) => `CASE WHEN tags_changed_at >= ${time}
  THEN strftime('%Y-%m-%dT%H:%M:%fZ', tags_changed_at, '+0.001 seconds') ELSE ${time} END`;

const ITEM_STATE = `
  SELECT workspace_id, public_id, visibility, sharing_revision, sharing_journaled, latest_version,
         draft_revision, deleted_at
  FROM items WHERE id = ?1`;

/** Reads an item for writing. An unknown item is null, a deleted or foreign one fails. */
export const findItemState = Effect.fn("findItemState")(function* (actor: Actor, itemId: string) {
  const item = yield* first<ItemState>(ITEM_STATE, itemId);
  if (!item) return null;
  if (item.workspace_id !== actor.workspaceId) {
    return yield* new Forbidden({ message: `The ID "${itemId}" is not available` });
  }
  if (item.deleted_at) {
    const message = `"${itemId}" was deleted and its ID cannot be reused`;
    return yield* new ItemDeleted({ message });
  }
  return item;
});

export const getItemState = Effect.fn("getItemState")(function* (actor: Actor, itemId: string) {
  const item = yield* findItemState(actor, itemId);
  return item ?? (yield* new NotFound({ message: `"${itemId}" does not exist` }));
});

/** Whether nothing was decided about sharing since the author looked. */
export const isAsSeen = (item: ItemState, seen: ExpectedSharing) =>
  item.sharing_revision === seen.revision && item.visibility === seen.visibility;

/** Not UNAVAILABLE, which asks for the same request again. That would undo the later decision. */
export const overtaken = (item: ItemState) =>
  new VersionConflict({
    message: "The sharing was changed in the meantime. Check it first",
    details: { currentVersion: item.latest_version },
  });

/**
 * A write that failed may have lost a race. This explains it if the state shows why, and passes on
 * the original failure otherwise. `checkState` succeeds with the earlier result of a retry.
 */
export const explainFailure =
  <Result, E2, R2>(checkState: Effect.Effect<Result | null, E2, R2>) =>
  <A, E, R>(write: Effect.Effect<A, E, R>) =>
    Effect.catch(write, (error) =>
      Effect.flatMap(
        checkState,
        (result): Effect.Effect<Result, E> =>
          result === null ? Effect.fail(error) : Effect.succeed(result),
      ),
    );
