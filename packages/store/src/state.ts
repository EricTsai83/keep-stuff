import {
  type ExpectedSharing,
  Forbidden,
  ItemDeleted,
  NotFound,
  VersionConflict,
} from "@keepstuff/core";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { CountRow, StoredTexts, TextOrNull, VisibilityColumn } from "./columns.ts";
import { exists, first, quoted, type Sql, sql } from "./database.ts";
import { CurrentTerms } from "./terms.ts";

/**
 * The workspace of the owner. All that is about the whole installation asks for it by name: the
 * journal, what is cleaned up, and what the owner is told. What guests have can then never be taken
 * for something of the owner's, nor the other way round.
 */
export const OWNER_WORKSPACE = "default";
export const OWNER = quoted(OWNER_WORKSPACE);

/** Who performs a write, and in which workspace. */
export type Actor = { readonly workspaceId: string; readonly name: string };

/** The records and files do not fit together, or changed under a write that relies on them. */
export class StoreFault extends Schema.TaggedError<StoreFault>()("StoreFault", {
  message: Schema.String,
}) {}

export const now = Effect.map(Clock.currentTimeMillis, (time) => new Date(time).toISOString());

const ItemState = Schema.Struct({
  workspace_id: Schema.String,
  /** The share key. The column is older than the name. */
  public_id: TextOrNull,
  visibility: VisibilityColumn,
  sharing_revision: Schema.Int,
  /** The last revision that the journal is known to have. */
  sharing_journaled: Schema.Int,
  latest_version: Schema.Int,
  draft_revision: Schema.Int,
  deleted_at: TextOrNull,
});
export type ItemState = typeof ItemState.Type;

/**
 * SQL for the tags of a published item `i`: what the owner changed them to since its latest version,
 * or else those of that version. `latest` is the tags of the latter.
 */
export const tagsOfItem = (latest: Sql) =>
  sql`COALESCE(CASE WHEN i.tags_version = i.latest_version THEN i.tags END, ${latest})`;
export const LATEST_TAGS = sql`(SELECT v.tags FROM versions v
  WHERE v.item_id = i.id AND v.version = i.latest_version)`;

const StoredTags = Schema.Struct({ tags: Schema.NullOr(StoredTexts) });

/** Null while nothing is published. */
export const findTags = (itemId: string) =>
  Effect.map(
    first(
      StoredTags,
      sql`SELECT ${tagsOfItem(LATEST_TAGS)} AS tags FROM items i WHERE i.id = ${itemId}`,
    ),
    (row) => row?.tags ?? null,
  );

/**
 * SQL for the time of a change of the tags. The journal keeps the latest one, so each has to be
 * later than the one before, whatever the clock says.
 */
export const laterChange = (time: string) => sql`CASE WHEN tags_changed_at >= ${time}
  THEN strftime('%Y-%m-%dT%H:%M:%fZ', tags_changed_at, '+0.001 seconds') ELSE ${time} END`;

const itemState = (itemId: string) => sql`
  SELECT workspace_id, public_id, visibility, sharing_revision, sharing_journaled, latest_version,
         draft_revision, deleted_at
  FROM items WHERE id = ${itemId}`;

/** All pages share their IDs, because the IDs are part of addresses. */
const notAvailable = (actor: Actor, itemId: string) =>
  new Forbidden({
    message:
      actor.workspaceId === OWNER_WORKSPACE
        ? `The ID "${itemId}" is taken by a guest. Choose another one, or end their trial first`
        : `The ID "${itemId}" is not available`,
  });

/** Fails if somebody else has the ID, also for an item that was deleted. */
export const requireOwnId = Effect.fn("requireOwnId")(function* (actor: Actor, itemId: string) {
  const isTaken = yield* exists(
    sql`SELECT 1 FROM items WHERE id = ${itemId} AND workspace_id <> ${actor.workspaceId}`,
  );
  if (isTaken) return yield* notAvailable(actor, itemId);
});

/** Reads an item for writing. An unknown item is null, a deleted or foreign one fails. */
export const findItemState = Effect.fn("findItemState")(function* (actor: Actor, itemId: string) {
  const item = yield* first(ItemState, itemState(itemId));
  if (!item) return null;
  if (item.workspace_id !== actor.workspaceId) {
    return yield* notAvailable(actor, itemId);
  }
  if (item.deleted_at) {
    const message = `"${itemId}" was deleted and its ID cannot be reused`;
    return yield* new ItemDeleted({ message });
  }
  return item;
});

export const getItemState = Effect.fn("getItemState")(function* (actor: Actor, itemId: string) {
  const unknown = new NotFound({ message: `"${itemId}" does not exist` });
  const item = yield* findItemState(actor, itemId).pipe(
    // A guest who only looks is not told what others have.
    Effect.catchTag("FORBIDDEN", (error) =>
      Effect.fail(actor.workspaceId === OWNER_WORKSPACE ? error : unknown),
    ),
  );
  return item ?? (yield* unknown);
});

/** Fails where a new item would be one too many. */
export const requireRoom = Effect.fn("requireRoom")(function* (actor: Actor) {
  const { pages, holder } = yield* CurrentTerms;
  if (pages === null) return;
  const row = yield* first(
    CountRow,

    sql`SELECT COUNT(*) AS count FROM items
     WHERE workspace_id = ${actor.workspaceId} AND deleted_at IS NULL`,
  );
  if ((row?.count ?? 0) < pages) return;
  const message = `${holder} holds at most ${pages} pages. Delete one to make room`;
  return yield* new Forbidden({ message, details: { limit: "pages" } });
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
