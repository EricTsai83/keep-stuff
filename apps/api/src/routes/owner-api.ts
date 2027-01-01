import {
  type CreatePreviewInput,
  DraftConflict,
  Forbidden,
  NotFound,
  OwnerApi,
  PREVIEW_LIFETIME_SECONDS,
  previewPath,
  type Scope,
  signPreviewToken,
  Unavailable,
} from "@keepstuff/core";
import {
  createToken,
  deleteItem,
  eraseTrials,
  findThumbnail,
  getDraft,
  getItem,
  getSystemStatus,
  getVersion,
  listTokens,
  openThumbnail,
  rebuildStep,
  renameTag,
  restoreVersion,
  revokeToken,
  setTags,
  setTrialSettings,
  undoRename,
} from "@keepstuff/store";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import * as Layer from "effect/Layer";
import {
  type Bindings,
  CurrentActor,
  CurrentGuest,
  CurrentSignIn,
  inMaintenance,
  WorkerEnv,
} from "../context.ts";
import { guard } from "../guard.ts";
import { Presenter } from "../present.ts";
import { askForThumbnail } from "../thumbnails.ts";
import { canHaveTrials, trialsStatus } from "../trials.ts";
import { answer, changeSharing, done, readHandlers } from "./library.ts";

/** The API of the management UI. Whoever asks is already signed in at this point. */
const management = HttpApiBuilder.group(OwnerApi, "management", (handlers) =>
  handlers
    .handleAll({
      ...readHandlers,
      getSession: () =>
        Effect.gen(function* () {
          const { signIn, email, name, picture } = yield* CurrentSignIn;
          const guest = yield* CurrentGuest;
          return {
            ...done,
            signIn,
            ...(email && { email }),
            ...(name && { name }),
            ...(picture && { picture }),
            ...(guest && { guest }),
          };
        }),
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
            yield* askForThumbnail({ itemId: id, type: "version", number: result.version });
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
      renameTag: ({ payload }) =>
        answer(
          Effect.gen(function* () {
            return { ...done, ...(yield* renameTag(yield* CurrentActor, payload)) };
          }),
        ),
      undoRename: ({ payload }) =>
        answer(
          Effect.gen(function* () {
            return { ...done, ...(yield* undoRename(yield* CurrentActor, payload)) };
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
        answer(
          Effect.gen(function* () {
            if (
              (yield* CurrentGuest) &&
              !payload.scopes.every((scope) => FOR_GUESTS.includes(scope))
            ) {
              const message = `Here, a token of yours can only have ${FOR_GUESTS.join(", ")}`;
              return yield* new Forbidden({ message, details: { limit: "guest" } });
            }
            return yield* createToken(yield* CurrentActor, payload);
          }),
        ),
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
      getTrials: () => answer(Effect.flatMap(WorkerEnv, trialsStatus)),
      setTrials: ({ payload }) =>
        answer(
          Effect.gen(function* () {
            const env = yield* WorkerEnv;
            yield* requireTrials(env);
            yield* setTrialSettings(payload);
            return yield* trialsStatus(env);
          }),
        ),
      endTrials: ({ payload }) =>
        answer(
          Effect.gen(function* () {
            yield* eraseTrials(payload.ids);
            return yield* trialsStatus(yield* WorkerEnv);
          }),
        ),
    })
    .handleRaw("getThumbnail", ({ params }) => answer(showThumbnail(params.id, params.name))),
);

const showThumbnail = Effect.fn("showThumbnail")(function* (itemId: string, name: string) {
  const key = yield* findThumbnail(yield* CurrentActor, itemId, name);
  const picture = key && (yield* openThumbnail(key));
  if (!picture) return yield* new NotFound({ message: "The picture does not exist" });
  return HttpServerResponse.raw(picture.body, {
    contentType: "image/webp",
    contentLength: picture.size,
    headers: { "Cache-Control": "private, max-age=31536000, immutable" },
  });
});

/** What a token may do that does not belong to the owner. */
const FOR_GUESTS: readonly Scope[] = ["read", "write", "publish"];

const requireTrials = Effect.fn("requireTrials")(function* (env: Bindings) {
  if (canHaveTrials(env)) return;
  return yield* new NotFound({ message: "This installation has no trials" });
});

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
  const guest = yield* CurrentGuest;
  const end = guest?.endsAt ? Math.floor(Date.parse(guest.endsAt) / 1000) : null;
  const longest = now + PREVIEW_LIFETIME_SECONDS;
  const expiresAt = end === null ? longest : Math.min(longest, end);
  const claims = { itemId, target, expiresAt, guest: guest?.id };
  const token = yield* signPreviewToken(claims, PREVIEW_SIGNING_KEY);
  return {
    url: CONTENT_ORIGIN + previewPath(token),
    expiresAt: new Date(expiresAt * 1000).toISOString(),
  };
});

export const ownerApi = HttpApiBuilder.layer(OwnerApi).pipe(
  Layer.provide(management),
  Layer.provide(guard),
);
