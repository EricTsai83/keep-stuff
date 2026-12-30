import { AgentApi, InvalidInput } from "@keepstuff/core";
import {
  findMissingBlobs,
  getDraft,
  getItem,
  getSharingRecord,
  importRecord,
  listDeletions,
  publishVersion,
  putBlob,
  recordBackup,
  saveDraft,
  withdrawForImport,
} from "@keepstuff/store";
import * as Effect from "effect/Effect";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import * as Layer from "effect/Layer";
import { Caller, CurrentActor, WorkerEnv } from "../context.ts";
import { guard } from "../guard.ts";
import { Presenter } from "../present.ts";
import { answer, changeSharing, done, download, readHandlers } from "./library.ts";

/** The API for the CLI and agents. */
const library = HttpApiBuilder.group(AgentApi, "library", (handlers) =>
  handlers
    .handleAll({
      ...readHandlers,
      getDraft: ({ params }) =>
        answer(Effect.flatMap(CurrentActor, (actor) => getDraft(actor, params.id))),
      getSharing: ({ params }) =>
        answer(
          Effect.gen(function* () {
            return { sharing: yield* getSharingRecord(yield* CurrentActor, params.id) };
          }),
        ),
      listDeletions: () =>
        answer(
          Effect.gen(function* () {
            return { deletions: yield* listDeletions(yield* CurrentActor) };
          }),
        ),
      findMissingBlobs: ({ payload }) =>
        answer(Effect.map(findMissingBlobs(payload.sha256), (missing) => ({ missing }))),
      saveDraft: ({ params: { id }, payload }) =>
        answer(
          Effect.gen(function* () {
            const actor = yield* CurrentActor;
            const { savedAt, ...input } = payload;
            const isImport = (yield* Caller).inMaintenance;
            if (isImport) yield* withdrawForImport(actor, id);
            const saved = yield* saveDraft(actor, id, isImport ? payload : input);
            const manageUrl = new Presenter(yield* WorkerEnv).manageUrl(id);
            return { ...done, id, ...saved, manageUrl };
          }),
        ),
      publish: ({ params: { id }, payload }) =>
        answer(
          Effect.gen(function* () {
            const actor = yield* CurrentActor;
            const result = yield* publishVersion(actor, id, payload);
            const { item } = yield* getItem(actor, id);
            return new Presenter(yield* WorkerEnv).published(item, result);
          }),
        ),
      setSharing: ({ params, payload }) => answer(changeSharing(params.id, payload)),
      recordBackup: () => answer(Effect.as(recordBackup(), done)),
      restoreRecord: ({ payload }) =>
        answer(
          Effect.flatMap(CurrentActor, (actor) => Effect.as(importRecord(actor, payload), done)),
        ),
      withdrawItem: ({ payload }) =>
        answer(
          Effect.flatMap(CurrentActor, (actor) =>
            Effect.as(withdrawForImport(actor, payload.itemId), done),
          ),
        ),
    })
    // Files are streamed in both directions.
    .handleRaw("downloadVersionFile", ({ params }) =>
      answer(download(params.id, { version: params.version }, params)),
    )
    .handleRaw("downloadDraftFile", ({ params }) => answer(download(params.id, "draft", params)))
    .handleRaw("uploadBlob", ({ params, request }) =>
      answer(
        Effect.gen(function* () {
          const size = Number(request.headers["content-length"] ?? Number.NaN);
          if (!Number.isSafeInteger(size) || size < 0) {
            return yield* new InvalidInput({ message: "Content-Length is required" });
          }
          const { body } = request.source as Request;
          yield* putBlob(params.sha256, body ?? new Blob([]).stream(), size);
          return done;
        }),
      ),
    ),
);

export const agentApi = HttpApiBuilder.layer(AgentApi).pipe(
  Layer.provide(library),
  Layer.provide(guard),
);
