import {
  type AppError,
  ERROR_STATUS,
  Forbidden,
  httpsLocation,
  Internal,
  InvalidInput,
  isAppError,
  MAINTENANCE_HEADER,
  MEMBER,
  NotFound,
  toErrorBody,
  Unavailable,
} from "@keepstuff/core";
import {
  asGuest,
  type Guest,
  isTransientFailure,
  type Store,
  spendChange,
  storeLayer,
} from "@keepstuff/store";
import * as ByteSize from "effect/ByteSize";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServer from "effect/http/HttpServer";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";
import { type AccessKeys, authenticateVisitor, remoteAccessKeys } from "./auth/access.ts";
import { visitSignIn } from "./auth/google.ts";
import { SIGN_IN_PATH } from "./auth/paths.ts";
import { requireSameOrigin } from "./auth/same-origin.ts";
import { requireToken } from "./auth/tokens.ts";
import {
  type Bindings,
  Caller,
  CurrentActor,
  CurrentGuest,
  CurrentSignIn,
  inMaintenance,
  type Session,
  WorkerEnv,
} from "./context.ts";
import { agentApi } from "./routes/agent-api.ts";
import { ownerApi } from "./routes/owner-api.ts";
import { guestLimit } from "./trials.ts";

/** Large enough for the file list of a full version. Files themselves are streamed. */
const JSON_LIMIT = ByteSize.bytes(1_000_000);
const UPLOAD_PATH = /^\/api\/v1\/blobs\/[^/]+$/;
/** The path of a file inside a version or draft, with slashes of its own. */
const FILE_PATH = /^(\/api\/v1\/items\/[^/]+\/(?:versions\/[^/]+|draft)\/files\/[^/]+\/)(.+)$/;
const RETRY_AFTER_SECONDS = "2";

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
      // Coming back from Google writes as well.
      if (!isRead(request) || isUnder(visit.path, SIGN_IN_PATH)) context.waitUntil(response);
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
  // `pnpm release --maintenance` waits until no copy of this Worker answers without it.
  if (inMaintenance(env)) response.headers.set(MAINTENANCE_HEADER, "true");
  if (env.SITE_ORIGIN.startsWith("https:")) {
    response.headers.set("Strict-Transport-Security", "max-age=31536000");
  }
  return response;
});

const isUnder = (path: string, folder: string) => path === folder || path.startsWith(`${folder}/`);
const isRead = ({ method }: Request) => method === "GET" || method === "HEAD";

/** Decides who may come in. */
const route = Effect.fn("route")(function* (visit: Visit, accessKeys: AccessKeys) {
  const { request, path, env, context } = visit;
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
  if (isUnder(path, "/admin/api")) {
    const authenticate = authenticateVisitor(request, env, accessKeys);
    return yield* callApi(visit, ownerRoutes, authenticate, requireSameOrigin(request));
  }
  if (isUnder(path, SIGN_IN_PATH)) {
    const response = yield* visitSignIn(request, env);
    response.headers.set("Cache-Control", "no-store");
    return response;
  }
  return yield* notFound;
});

const NO_ENDPOINT = new NotFound({ message: "This endpoint does not exist" });
const notFound = Effect.fail(NO_ENDPOINT);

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
    const { guest = null } = session;
    const store = yield* Effect.context<Store>();
    if (guest) yield* guestLimit(env)?.(`guest ${guest.id}`) ?? notFound;
    const handled = routes.pipe(
      Effect.mapError((error) => (error.reason._tag === "RouteNotFound" ? NO_ENDPOINT : error)),
      Effect.provideService(HttpServerRequest.HttpServerRequest, yield* readRequest(visit)),
      Effect.provideService(CurrentActor, session.actor),
      Effect.provideService(CurrentSignIn, {
        signIn: session.signIn ?? "access",
        email: session.email,
        name: session.name,
        picture: session.picture,
      }),
      Effect.provideService(CurrentGuest, guest),
      Effect.provideService(Caller, {
        scopes: session.scopes,
        inMaintenance: inMaintenance(env),
        spend: guest && Effect.provide(Effect.mapError(spend(guest), toAppError), store),
      }),
      Effect.provideService(WorkerEnv, env),
      Effect.scoped,
    );
    // The handlers do not choose whose terms apply, so none can forget to.
    const answer = yield* guest ? asGuest(guest)(handled) : handled;
    return HttpServerResponse.toWeb(answer, { withoutBody: request.method === "HEAD" });
  }).pipe(
    Effect.provide(storeLayer(env)),
    Effect.catchCause((cause) => failed(visit, cause)),
  );

  // Only a picture says something else.
  if (!response.headers.has("Cache-Control")) response.headers.set("Cache-Control", "no-store");
  if (response.status === ERROR_STATUS.UNAVAILABLE) {
    response.headers.set("Retry-After", RETRY_AFTER_SECONDS);
  }
  // Strangers have no session, so they cannot fill the log.
  if (session) logWrite(visit, session, response.status, Date.now() - started);
  return response;
});

/** What a guest does has to end somewhere, also if a program does it. */
const spend = Effect.fn("spend")(function* ({ id, endsAt }: Guest) {
  if (yield* spendChange(id)) return;
  const message = endsAt
    ? "This trial has made as many changes as it can"
    : `This account can make ${MEMBER.changesPerDay} changes a day. Go on tomorrow`;
  return yield* new Forbidden({ message, details: { limit: "changes" } });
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
  // Token names tell agents apart. The owner's name is an email address and stays out, and so is
  // whatever a guest calls a token.
  const by = session.guest
    ? `guest ${session.guest.id}`
    : session.scopes === null
      ? "owner"
      : session.actor.name;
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
      const details = { path, code: failure._tag, error: Cause.pretty(cause) };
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
