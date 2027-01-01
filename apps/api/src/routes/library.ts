import {
  type AppError,
  FILE_KINDS,
  isAppError,
  type ListItemsInput,
  NotFound,
  type ShareInput,
} from "@keepstuff/core";
import { getItem, getVersion, listItems, openLibraryFile, setSharing } from "@keepstuff/store";
import * as Effect from "effect/Effect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import { Caller, CurrentActor, WorkerEnv } from "../context.ts";
import { Presenter } from "../present.ts";

/** What the token API and the management UI share. */

/**
 * Keeps only the failures that a caller can do something about. The rest are faults of KeepStuff or
 * outages of its storage, which the app logs and turns into an answer in one place.
 */
export const answer = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.catch(effect, (error) =>
    isAppError(error) && error._tag !== "INTERNAL"
      ? Effect.fail(error as Extract<E, AppError>)
      : Effect.die(error),
  );

/** The answer to what has no result of its own. */
export const done = { ok: true } as const;

type ItemRequest = { readonly params: { readonly id: string } };
type VersionRequest = { readonly params: { readonly id: string; readonly version: number } };

export const readHandlers = {
  listItems: ({ query }: { readonly query: ListItemsInput }) =>
    answer(
      Effect.gen(function* () {
        const { items, nextCursor } = yield* listItems(yield* CurrentActor, query);
        const present = new Presenter(yield* WorkerEnv);
        // A token cannot open the pictures, so they are left out for it.
        const isSignedIn = (yield* Caller).scopes === null;
        return {
          items: items.map((item) => (isSignedIn ? present.pictured(item) : present.item(item))),
          nextCursor,
        };
      }),
    ),
  getItem: ({ params }: ItemRequest) =>
    answer(
      Effect.gen(function* () {
        const detail = yield* getItem(yield* CurrentActor, params.id);
        return new Presenter(yield* WorkerEnv).itemDetail(detail);
      }),
    ),
  getVersion: ({ params }: VersionRequest) =>
    answer(Effect.flatMap(CurrentActor, (actor) => getVersion(actor, params.id, params.version))),
};

export const changeSharing = Effect.fn("changeSharing")(function* (
  itemId: string,
  input: ShareInput,
) {
  const sharing = yield* setSharing(yield* CurrentActor, itemId, input);
  return new Presenter(yield* WorkerEnv).shared(itemId, sharing);
});

/** Always a download: author files must never render on the management domain. */
export const download = Effect.fn("download")(function* (
  itemId: string,
  from: { version: number } | "draft",
  file: { readonly kind: string; readonly path: string },
) {
  const kind = FILE_KINDS.find((value) => value === file.kind);
  if (!kind) return yield* new NotFound({ message: "The file does not exist" });
  const opened = yield* openLibraryFile(yield* CurrentActor, itemId, from, kind, file.path);
  return HttpServerResponse.raw(opened.body, {
    contentType: "application/octet-stream",
    contentLength: opened.file.size,
    headers: { "Content-Disposition": "attachment", ETag: `"${opened.file.sha256}"` },
  });
});
