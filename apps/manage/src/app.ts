import {
  type AppError,
  ERROR_STATUS,
  httpsLocation,
  Internal,
  InvalidInput,
  isAppError,
  MAINTENANCE_HEADER,
  managePolicy,
  NotFound,
  toErrorBody,
  Unavailable,
} from "@keepstuff/core";
import { isTransientFailure, type Store, storeLayer } from "@keepstuff/store";
import * as ByteSize from "effect/ByteSize";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServer from "effect/http/HttpServer";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";
import {
  type AccessKeys,
  authenticateOwner,
  remoteAccessKeys,
  requireSameOrigin,
} from "./auth/access.ts";
import { requireToken } from "./auth/tokens.ts";
import {
  type Bindings,
  Caller,
  CurrentActor,
  inMaintenance,
  type Session,
  WorkerEnv,
} from "./context.ts";
import { agentApi } from "./routes/agent-api.ts";
import { ownerApi } from "./routes/owner-api.ts";

/** Large enough for the file list of a full version. Files themselves are streamed. */
const JSON_LIMIT = ByteSize.bytes(1_000_000);
/** Open to everyone. Cloudflare Access must let the same paths through. See docs/operations.md. */
const PUBLIC_PATHS = ["/a", "/explore", "/_keepstuff"];
const UPLOAD_PATH = /^\/api\/v1\/blobs\/[^/]+$/;
/** The path of a file inside a version or draft, with slashes of its own. */
const FILE_PATH = /^(\/api\/v1\/items\/[^/]+\/(?:versions\/[^/]+|draft)\/files\/[^/]+\/)(.+)$/;
const RETRY_AFTER_SECONDS = "2";
/** Vite puts a hash of the content in these names. */
const HASHED_ASSET = /^\/assets\/.+\.(?:js|css|svg|png|woff2)$/;

type Visit = {
  readonly request: Request;
  readonly path: string;
  readonly env: Bindings;
  readonly context: ExecutionContext;
};

export function createApp({ accessKeys = remoteAccessKeys }: { accessKeys?: AccessKeys } = {}) {
  return {
    fetch: (request: Request, env: Bindings, context: ExecutionContext): Promise<Response> => {
      const visit = { request, path: new URL(request.url).pathname, env, context };
      const response = Effect.runPromise(respond(visit, accessKeys));
      // Cloudflare stops a request whose caller hangs up. A write could then be in D1 and not yet in
      // the journal.
      if (!isRead(request)) context.waitUntil(response);
      return response;
    },
  };
}

const respond = Effect.fn("respond")(function* (visit: Visit, accessKeys: AccessKeys) {
  const { request, env } = visit;
  // Sign-ins and tokens must never travel in the clear, not even to be refused.
  const secure = httpsLocation(request.url, env.SITE_ORIGIN);
  if (secure) return new Response(null, { status: 308, headers: { Location: secure } });

  const answer = yield* route(visit, accessKeys).pipe(
    Effect.catchCause((cause) => failed(visit, cause)),
  );
  // Also of what was refused before anything knew about the method.
  const response = request.method === "HEAD" ? new Response(null, answer) : answer;
  response.headers.set("X-Content-Type-Options", "nosniff");
  response.headers.set("Referrer-Policy", "no-referrer");
  // `pnpm release --maintenance` waits until no copy of this Worker answers without it. The public
  // pages come from the other Worker, which says so itself.
  if (inMaintenance(env) && !isPublicPage(visit)) response.headers.set(MAINTENANCE_HEADER, "true");
  if (env.SITE_ORIGIN.startsWith("https:")) {
    response.headers.set("Strict-Transport-Security", "max-age=31536000");
  }
  return response;
});

const isUnder = (path: string, folder: string) => path === folder || path.startsWith(`${folder}/`);
const isRead = ({ method }: Request) => method === "GET" || method === "HEAD";
const isPublicPage = ({ request, path }: Visit) =>
  isRead(request) && PUBLIC_PATHS.some((folder) => isUnder(path, folder));

/** Decides who may come in, from the most public address to the most private one. */
const route = Effect.fn("route")(function* (visit: Visit, accessKeys: AccessKeys) {
  const { request, path, env, context } = visit;
  if (isPublicPage(visit)) {
    return yield* publicPage(visit);
  }

  if (isUnder(path, "/api/v1")) {
    const authenticate = Effect.gen(function* () {
      const session = yield* requireToken(request, env);
      if (session.recordUse) {
        const store = yield* Effect.context<Store>();
        context.waitUntil(Effect.runPromiseWith(store)(session.recordUse));
      }
      return session;
    });
    return yield* callApi(visit, agentRoutes, authenticate);
  }
  if (isUnder(path, "/api")) return yield* notFound;

  // Everything below, including the UI's own files, needs the owner's sign-in.
  const authenticate = authenticateOwner(request, env, accessKeys);
  if (isUnder(path, "/admin/api")) {
    return yield* callApi(visit, ownerRoutes, authenticate, requireSameOrigin(request));
  }
  yield* authenticate;
  if (isUnder(path, "/admin") || !isRead(request)) return yield* notFound;
  return yield* asset(visit);
});

const NO_ENDPOINT = new NotFound({ message: "This endpoint does not exist" });
const notFound = Effect.fail(NO_ENDPOINT);

/**
 * Share pages and the public list. A Worker that can only read renders them, so nothing that
 * readers can reach runs with write access.
 */
const publicPage = ({ request, env }: Visit) =>
  Effect.tryPromise(async () => copyOf(await env.PUBLIC_PAGES.fetch(request))).pipe(
    Effect.catch(({ cause }) => {
      // The message may name the address, and a share link must stay out of the logs.
      const error = cause instanceof Error ? cause.name : typeof cause;
      const isTransient = isTransientFailure(cause);
      console.error({ event: "public_pages_failed", error, isTransient });
      // Open share pages keep their content on a 503 and ask again later.
      const headers = { "Cache-Control": "no-store", "Retry-After": RETRY_AFTER_SECONDS };
      return Effect.succeed(
        new Response("This can’t be opened right now. Please try again in a moment.", {
          status: 503,
          headers,
        }),
      );
    }),
  );

/** A file of the management UI. */
const asset = Effect.fn("asset")(function* ({ request, path, env }: Visit) {
  const response = copyOf(yield* Effect.promise(() => env.ASSETS.fetch(request)));
  response.headers.set("Content-Security-Policy", managePolicy(env.CONTENT_ORIGIN));
  // An unknown path answers with the UI's HTML, which must not be kept under an asset's name.
  const isHtml = response.headers.get("Content-Type")?.startsWith("text/html") ?? true;
  if (response.ok && HASHED_ASSET.test(path) && !isHtml) {
    response.headers.set("Cache-Control", "private, max-age=31536000, immutable");
  }
  return response;
});

/** The headers of a fetched response cannot be changed. */
const copyOf = (response: Response) => new Response(response.body, response);

// ── The two APIs ─────────────────────────────────────────────────────────────────────────────

/** Paths mean exactly what they say, and a file's path fits into one even when it is encoded. */
const routerConfig = Layer.succeed(HttpRouter.RouterConfig, {
  caseSensitive: true,
  ignoreDuplicateSlashes: false,
  ignoreTrailingSlash: false,
  maxParamLength: 10_000,
  // A semicolon is part of a name. The router would drop it and everything after it.
  useSemicolonDelimiter: false,
});
/** A path with an empty part, such as an ID that was left out. */
const EMPTY_PART = /\/(?:\/|$)/;
/** Letters, digits and `-._~`, which mean the same whether they are encoded or not. */
const NEEDLESSLY_ENCODED = /%(?:3\d|[46][1-9a-f]|[57][\da]|2[de]|5f|7e)/gi;

/** The path as the router sees it. */
const asRouted = (path: string) => path.replace(NEEDLESSLY_ENCODED, decodeURIComponent);

/** Built once for all requests. What belongs to a single request is provided to each run. */
const routesOf = <A, E, R>(api: Layer.Layer<A, E, R>) =>
  HttpRouter.toHttpEffect(api).pipe(
    Effect.provide(Layer.merge(HttpServer.layerServices, routerConfig)),
    Scope.provide(Scope.makeUnsafe()),
  );
const agentRoutes = Effect.runSync(routesOf(agentApi));
const ownerRoutes = Effect.runSync(routesOf(ownerApi));

const callApi = Effect.fn("callApi")(function* <E>(
  visit: Visit,
  routes: typeof agentRoutes | typeof ownerRoutes,
  authenticate: Effect.Effect<Session, E, Store>,
  /** Comes after signing in, so that the log shows what it turns away. */
  checkRequest: Effect.Effect<void, AppError> = Effect.void,
) {
  const { request, env } = visit;
  const started = Date.now();
  let session: Session | null = null;
  const response = yield* Effect.gen(function* () {
    session = yield* authenticate;
    yield* checkRequest;
    const answer = yield* routes.pipe(
      Effect.mapError((error) => (error.reason._tag === "RouteNotFound" ? NO_ENDPOINT : error)),
      Effect.provideService(HttpServerRequest.HttpServerRequest, yield* readRequest(visit)),
      Effect.provideService(CurrentActor, session.actor),
      Effect.provideService(Caller, { scopes: session.scopes, inMaintenance: inMaintenance(env) }),
      Effect.provideService(WorkerEnv, env),
      Effect.scoped,
    );
    return HttpServerResponse.toWeb(answer, { withoutBody: request.method === "HEAD" });
  }).pipe(
    Effect.provide(storeLayer(env)),
    Effect.catchCause((cause) => failed(visit, cause)),
  );

  response.headers.set("Cache-Control", "no-store");
  if (response.status === ERROR_STATUS.UNAVAILABLE) {
    response.headers.set("Retry-After", RETRY_AFTER_SECONDS);
  }
  // Strangers have no session, so they cannot fill the log.
  if (session) logWrite(visit, session, response.status, Date.now() - started);
  return response;
});

const readRequest = Effect.fn("readRequest")(function* (visit: Visit) {
  const { request } = visit;
  // Who may come in was decided by the path as it is.
  const path = asRouted(visit.path);
  if (EMPTY_PART.test(path)) return yield* notFound;
  // The path of a file is a single parameter to the router, so its slashes must not separate
  // anything.
  const [, folder, file] = FILE_PATH.exec(path) ?? [];
  const routed = folder && file ? folder + file.replaceAll("/", "%2F") : path;
  const url = routed + firstOfEach(request.url);
  const isUpload = request.method === "PUT" && UPLOAD_PATH.test(path);
  if (isRead(request) || isUpload) return HttpServerRequest.fromWeb(request).modify({ url });
  // Everything else is JSON, whatever the caller calls it, and even if there is nothing.
  const headers = new Headers(request.headers);
  headers.set("Content-Type", "application/json");
  const json = HttpServerRequest.fromWeb(new Request(request, { headers })).modify({ url });
  // The request keeps what was read here for the handler.
  yield* json.text.pipe(
    Effect.provideService(HttpServerRequest.MaxBodySize, JSON_LIMIT),
    Effect.mapError(({ reason }) =>
      reason._tag === "RequestParseError" && reason.reason === "BodyTooLarge"
        ? new InvalidInput({ message: "The request is too large" })
        : reason,
    ),
  );
  return json;
});

/** The query of a URL. Of a parameter that is repeated, only the first one counts. */
function firstOfEach(url: string): string {
  const first = new Map<string, string>();
  for (const [name, value] of new URL(url).searchParams) {
    if (!first.has(name)) first.set(name, value);
  }
  return first.size > 0 ? `?${new URLSearchParams([...first])}` : "";
}

/** Who changed what, without its content. Uploads are left out: a publish names its files. */
function logWrite({ request, path }: Visit, session: Session, status: number, duration: number) {
  if (isRead(request) || asRouted(path).startsWith("/api/v1/blobs/")) return;
  // Token names tell agents apart. The owner's name is an email address and stays out.
  const by = session.scopes === null ? "owner" : session.actor.name;
  console.log({
    event: "write",
    method: request.method,
    path,
    by,
    status,
    milliseconds: duration,
  });
}

// ── Failures ─────────────────────────────────────────────────────────────────────────────────

const failed = ({ path }: Visit, cause: Cause.Cause<unknown>) =>
  Effect.sync(() => {
    const error = Cause.squash(cause);
    const failure = toAppError(error);
    if (failure !== error || failure._tag === "INTERNAL") {
      // A share link is what grants access to its page, so links stay out of the logs.
      const loggable = path.startsWith("/a/") ? "/a/" : path;
      const details = { path: loggable, code: failure._tag, error: Cause.pretty(cause) };
      console.error({ event: "request_failed", ...details });
    }
    const headers = new Headers({ "Cache-Control": "no-store" });
    if (failure._tag === "UNAVAILABLE") headers.set("Retry-After", RETRY_AFTER_SECONDS);
    return Response.json(toErrorBody(failure), { status: ERROR_STATUS[failure._tag], headers });
  });

/** An outage is worth a retry with the same input. Anything else would fail again. */
function toAppError(error: unknown): AppError {
  if (isAppError(error)) return error;
  return isTransientFailure(error)
    ? new Unavailable({ message: "Storage is not available right now. Try again" })
    : new Internal({ message: "Something went wrong. Try again" });
}
