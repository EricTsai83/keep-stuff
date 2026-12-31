import {
  type CreatePreviewInput,
  DraftConflict,
  OwnerApi,
  PREVIEW_LIFETIME_SECONDS,
  previewPath,
  signPreviewToken,
  Unavailable,
} from "@keepstuff/core";
import {
  createToken,
  deleteItem,
  getDraft,
  getItem,
  getSystemStatus,
  getVersion,
  listTokens,
  rebuildStep,
  restoreVersion,
  revokeToken,
  setTags,
} from "@keepstuff/store";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import * as Layer from "effect/Layer";
import { CurrentActor, CurrentSignIn, inMaintenance, WorkerEnv } from "../context.ts";
import { guard } from "../guard.ts";
import { Presenter } from "../present.ts";
import { answer, changeSharing, done, readHandlers } from "./library.ts";

/** The API of the management UI. The owner is already signed in at this point. */
const management = HttpApiBuilder.group(OwnerApi, "management", (handlers) =>
  handlers.handleAll({
    ...readHandlers,
    getSession: () => Effect.map(CurrentSignIn, (signIn) => ({ ...done, signIn })),
    // The owner may hide what a restore brought back before anyone can see it, but not share.
    setSharing: ({ params, payload }) =>
      answer(
        Effect.gen(function* () {
          if (payload.visibility !== "private" && inMaintenance(yield* WorkerEnv)) {
            const message = "Maintenance is in progress. Share it afterwards";
            return yield* new Unavailable({ message });
          }
          return yield* changeSharing(params.id, payload);
        }),
      ),
    restoreVersion: ({ params: { id, version }, payload }) =>
      answer(
        Effect.gen(function* () {
          const actor = yield* CurrentActor;
          const { expectedVersion, expectedSharing } = payload;
          const result = yield* restoreVersion(
            actor,
            id,
            version,
            expectedVersion,
            expectedSharing,
          );
          const detail = yield* getItem(actor, id);
          const presenter = new Presenter(yield* WorkerEnv);
          return {
            ...presenter.published(detail.item, result),
            item: presenter.itemDetail(detail),
          };
        }),
      ),
    setTags: ({ params: { id }, payload }) =>
      answer(
        Effect.gen(function* () {
          const actor = yield* CurrentActor;
          const { journalPending } = yield* setTags(actor, id, payload);
          const item = new Presenter(yield* WorkerEnv).itemDetail(yield* getItem(actor, id));
          return { ...done, item, journalPending };
        }),
      ),
    createPreview: ({ params, payload }) => answer(createPreview(params.id, payload)),
    deleteItem: ({ params, payload }) =>
      answer(
        Effect.gen(function* () {
          return { ...done, ...(yield* deleteItem(yield* CurrentActor, params.id, payload)) };
        }),
      ),
    listTokens: () =>
      answer(
        Effect.gen(function* () {
          return { tokens: yield* listTokens(yield* CurrentActor) };
        }),
      ),
    createToken: ({ payload }) =>
      answer(Effect.flatMap(CurrentActor, (actor) => createToken(actor, payload))),
    revokeToken: ({ params }) =>
      answer(
        Effect.flatMap(CurrentActor, (actor) =>
          Effect.as(revokeToken(actor, params.tokenId), done),
        ),
      ),
    getSystem: () =>
      answer(
        Effect.gen(function* () {
          const maintenance = inMaintenance(yield* WorkerEnv);
          return { ...(yield* getSystemStatus()), maintenance };
        }),
      ),
    rebuild: ({ query }) =>
      answer(Effect.flatMap(CurrentActor, (actor) => rebuildStep(actor, query.cursor ?? null))),
  }),
);

const createPreview = Effect.fn("createPreview")(function* (
  itemId: string,
  target: typeof CreatePreviewInput.Type,
) {
  const actor = yield* CurrentActor;
  if (target.type === "version") {
    yield* getVersion(actor, itemId, target.number);
  } else {
    const { revision } = yield* getDraft(actor, itemId);
    if (revision !== target.number) {
      const details = { currentRevision: revision };
      return yield* new DraftConflict({ message: "The draft changed", details });
    }
  }
  const { CONTENT_ORIGIN, PREVIEW_SIGNING_KEY } = yield* WorkerEnv;
  const now = Math.floor((yield* Clock.currentTimeMillis) / 1000);
  const expiresAt = now + PREVIEW_LIFETIME_SECONDS;
  const token = yield* signPreviewToken({ itemId, target, expiresAt }, PREVIEW_SIGNING_KEY);
  return {
    url: CONTENT_ORIGIN + previewPath(token),
    expiresAt: new Date(expiresAt * 1000).toISOString(),
  };
});

export const ownerApi = HttpApiBuilder.layer(OwnerApi).pipe(
  Layer.provide(management),
  Layer.provide(guard),
);
