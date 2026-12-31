import {
  AgentApi,
  type BackupRecord,
  type ErrorCode,
  type FileKind,
  type SaveDraftInput,
  type VersionContent,
  type Visibility,
} from "@keepstuff/core";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import type { HttpClientError } from "effect/http/HttpClientError";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiClient from "effect/http-api/HttpApiClient";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { type Connection, loadConnection } from "./credentials.ts";
import { CliError, internal } from "./errors.ts";

/** How often a request is sent before its failure is passed on. */
const Attempts = Context.Reference<number>("keepstuff/Attempts", { defaultValue: () => 3 });
const RETRY_DELAY_MS = 500;
/** A longer wait is for the user to decide on. */
const LONGEST_WAIT_MS = 10_000;

/** The server judges what it is sent, so that every client gets the same explanation. */
const unchecked = { disableChecks: true };
const api = AgentApi.annotate(HttpApi.ParamsParseOptions, unchecked)
  .annotate(HttpApi.QueryParseOptions, unchecked)
  .annotate(HttpApi.PayloadParseOptions, unchecked);

type ListQuery = {
  readonly query?: string | undefined;
  readonly cursor?: string | undefined;
  readonly limit?: number | undefined;
  readonly sort?: "updated" | "id";
};

/**
 * Talks to the management API. Brief outages are retried here instead of being passed on. That is
 * safe for a write as well, because the server recognizes a retry. Only `share` is an exception.
 */
const make = Effect.fn("ApiClient.make")(function* ({ url, token }: Connection) {
  const httpClient = (yield* HttpClient.HttpClient).pipe(
    HttpClient.mapRequest(HttpClientRequest.bearerToken(token)),
    HttpClient.transform((execute, request) => sendReliably(url, request, execute)),
  );
  const client = yield* HttpApiClient.makeWith(api, { httpClient, baseUrl: url });

  /** The known failures are found before the answer is read, so what is left is a mismatch. */
  const call = <A, E>(answer: Effect.Effect<A, E>) =>
    Effect.mapError(answer, (error) =>
      error instanceof CliError
        ? error
        : internal(
            "The server's answer is not what this CLI expects. Update the older of the two",
            error,
          ),
    );

  /** A URL would lose these, so Effect dies instead of putting them into a path. */
  const checkId = (id: string) =>
    id === "." || id === ".."
      ? Effect.fail(new CliError({ code: "NOT_FOUND", message: `"${id}" does not exist` }))
      : Effect.void;

  return {
    url,
    // An empty cursor is none. Taken for one, it would ask for what comes after the last page.
    listItems: ({ query = "", cursor, limit = 50, sort = "updated" }: ListQuery) =>
      call(client.listItems({ query: { query, limit, sort, ...(cursor && { cursor }) } })),
    getItem: (id: string) =>
      Effect.andThen(checkId(id), call(client.getItem({ params: { id } }))).pipe(
        Effect.filterOrFail(
          (item) => item.id === id,
          () => internal("The server sent another item"),
        ),
      ),
    getVersion: (id: string, version: number) =>
      call(client.getVersion({ params: { id, version } })),
    getDraft: (id: string) => call(client.getDraft({ params: { id } })),
    getSharing: (id: string) =>
      call(client.getSharing({ params: { id } })).pipe(Effect.map(({ sharing }) => sharing)),
    listDeletions: () =>
      call(client.listDeletions()).pipe(Effect.map(({ deletions }) => deletions)),
    download: (id: string, from: number | "draft", kind: FileKind, path: string) =>
      call(
        from === "draft"
          ? client.downloadDraftFile({ params: { id, kind, path } })
          : client.downloadVersionFile({ params: { id, version: from, kind, path } }),
      ),
    findMissing: (sha256: readonly string[]) =>
      call(client.findMissingBlobs({ payload: { sha256 } })).pipe(
        Effect.map(({ missing }) => missing),
      ),
    upload: (sha256: string, bytes: Uint8Array) =>
      call(client.uploadBlob({ params: { sha256 }, payload: bytes })),
    saveDraft: (id: string, input: SaveDraftInput) =>
      call(client.saveDraft({ params: { id }, payload: input })),
    publish: (
      id: string,
      input: { readonly expectedVersion: number } & (
        | { readonly content: VersionContent; readonly changesTags: boolean }
        | { readonly draftRevision: number }
      ),
    ) => call(client.publish({ params: { id }, payload: input })),
    share: (id: string, visibility: Visibility, expectedVersion = 0) => {
      if (visibility === "private") {
        const payload = { visibility };
        return Effect.andThen(checkId(id), call(client.setSharing({ params: { id }, payload })));
      }
      // If the answer gets lost, the owner may have stopped sharing before a repeat arrives, which
      // would then undo that. Going private again harms nobody.
      const payload = { visibility, expectedVersion };
      return Effect.andThen(checkId(id), call(client.setSharing({ params: { id }, payload }))).pipe(
        Effect.provideService(Attempts, 1),
      );
    },
    recordBackup: () => call(client.recordBackup()),
    restoreRecord: (record: BackupRecord) => call(client.restoreRecord({ payload: record })),
    withdrawItem: (itemId: string) => call(client.withdrawItem({ payload: { itemId } })),
  };
});

export class ApiClient extends Context.Service<
  ApiClient,
  Effect.Success<ReturnType<typeof make>>
>()("keepstuff/ApiClient") {
  static readonly layerOf = (connection: Connection) =>
    Layer.effect(ApiClient, make(connection)).pipe(Layer.provide(FetchHttpClient.layer));

  static readonly layer = Layer.unwrap(Effect.map(loadConnection(), ApiClient.layerOf));
}

/** Turns every failure into a `CliError`, and asks again after those that may pass. */
const sendReliably = Effect.fnUntraced(function* (
  url: string,
  request: HttpClientRequest.HttpClientRequest,
  execute: Effect.Effect<HttpClientResponse.HttpClientResponse, HttpClientError>,
) {
  // The body is read as part of the attempt, so an answer that breaks off is asked for again too.
  // Something in between may have cut it short unnoticed, and then it is no JSON any more.
  const attempt = Effect.gen(function* () {
    const response = yield* execute;
    const body = yield* response.arrayBuffer;
    if (isSuccess(response) && !isFile(response)) yield* checkJson(body);
    return { response, body };
  }).pipe(
    // Never follow a redirect: it would lead to a sign-in page, not to the API.
    Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
    Effect.provideService(HttpClient.TracerPropagationEnabled, false),
    Effect.mapError((error) => unreachable(url, error)),
    Effect.result,
  );
  const attempts = yield* Attempts;
  for (let count = 1; ; count++) {
    let failure: CliError;
    let wait = RETRY_DELAY_MS * 2 ** (count - 1);
    const result = yield* attempt;
    if (result._tag === "Success") {
      const { response, body } = result.success;
      const { status, headers } = response;
      if (isSuccess(response)) {
        return HttpClientResponse.fromWeb(request, new Response(body, { status, headers }));
      }
      failure = toError(status, body);
      const requested = Number(headers["retry-after"] ?? 0) * 1000;
      if (requested > wait) wait = Math.min(requested, LONGEST_WAIT_MS);
    } else failure = result.failure;
    if (failure.code !== "UNAVAILABLE" || count >= attempts) return yield* failure;
    // Uploads run side by side. Spreading them out keeps them from all returning at once.
    yield* Effect.sleep(wait * (1 + Math.random() / 2));
  }
});

type Answer = HttpClientResponse.HttpClientResponse;
const isSuccess = ({ status }: Answer) => status >= 200 && status < 300;
const isFile = ({ headers }: Answer) => headers["content-type"] === "application/octet-stream";

/** Fails also if there is nothing at all, which Effect would take for `null`. */
const checkJson = (body: ArrayBuffer) =>
  Effect.try({
    try: () => void JSON.parse(new TextDecoder().decode(body)),
    catch: (error) => error as SyntaxError,
  });

/** The errors behind it may repeat what was sent, with the token, or what came back. */
function unreachable(url: string, error: HttpClientError | SyntaxError): CliError {
  const cause = error.cause instanceof Error ? (error.cause.cause ?? error.cause) : error;
  const { code } = cause as { code?: unknown };
  const reason =
    error instanceof SyntaxError
      ? "its answer is not complete"
      : typeof code === "string"
        ? code
        : "the connection failed";
  const message = `Could not reach ${url}: ${reason}`;
  return new CliError({ code: "UNAVAILABLE", message, cause: error });
}

/** A newer server may have codes that this CLI does not know. */
const decodeFailure = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      ok: Schema.Literal(false),
      error: Schema.Struct({
        code: Schema.String,
        message: Schema.String,
        details: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
      }),
    }),
  ),
);

function toError(status: number, body: ArrayBuffer): CliError {
  const failure = decodeFailure(new TextDecoder().decode(body));
  if (Option.isSome(failure)) {
    const { code, message, details } = failure.value.error;
    return new CliError({ code: code as ErrorCode, message, details });
  }
  // Not from KeepStuff: a proxy, or Cloudflare Access guarding the API path by mistake.
  const code = status >= 500 || status === 429 ? "UNAVAILABLE" : "INTERNAL";
  return new CliError({ code, message: `Unexpected answer from the server (HTTP ${status})` });
}
