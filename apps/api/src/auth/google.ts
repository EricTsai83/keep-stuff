import { InvalidInput, NotFound, type TrialNotice, toHex, Unavailable } from "@keepstuff/core";
import {
  admitToTrial,
  findAccounts,
  getPersonKey,
  getTrialState,
  type Store,
  startTrial,
  storeLayer,
} from "@keepstuff/store";
import * as ByteSize from "effect/ByteSize";
import * as Effect from "effect/Effect";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import { type Bindings, hasGoogle, inMaintenance, isOwner } from "../context.ts";
import { addressOf, canHaveTrials, guestLimit } from "../trials.ts";
import { SIGN_IN_PAGE, SIGN_IN_PATH } from "./paths.ts";
import { requireSameOrigin } from "./same-origin.ts";

const START = `POST ${SIGN_IN_PATH}/google`;
const CALLBACK = `GET ${SIGN_IN_PATH}/callback/google`;
const SIGN_OUT = `POST ${SIGN_IN_PATH}/sign-out`;
/** Whether the page for signing in should offer a trial. Anyone may ask. */
const TRIAL_NOTICE = `GET ${SIGN_IN_PATH}/trial`;

const BODY_LIMIT = ByteSize.bytes(10_000);
const LONGEST_PATH = 600;

/** Loaded when somebody needs it. The CLI and readers never do, and it is larger than the rest. */
const load = Effect.fn("loadSignIn")(function* (request: Request, env: Bindings) {
  const { GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, SIGN_IN_SECRET } = env;
  if (!GOOGLE_CLIENT_ID || !GOOGLE_CLIENT_SECRET || !SIGN_IN_SECRET) return null;
  const { signInWith } = yield* Effect.promise(() => import("./better-auth.ts"));
  // Belongs to one request, like the database it is given.
  return signInWith({
    database: env.DB,
    origin: env.SITE_ORIGIN,
    secret: SIGN_IN_SECRET,
    clientId: GOOGLE_CLIENT_ID,
    clientSecret: GOOGLE_CLIENT_SECRET,
    ...admissionsOf(request, env),
  });
});

const NOT_ALLOWED = "not_allowed";
const UNAVAILABLE = "unavailable";

/** Who may sign in: the owner, guests, and whoever may start a trial. */
function admissionsOf(request: Request, env: Bindings) {
  // Nobody starts anything while the installation is closed.
  const limit = inMaintenance(env) ? null : guestLimit(env);
  const run = <A, E>(effect: Effect.Effect<A, E, Store>) =>
    Effect.runPromise(Effect.provide(effect, storeLayer(env)));
  const personOf = async (googleId: string) => recognize(googleId, await run(getPersonKey()));
  return {
    refuses: async (email: string, googleId: string) => {
      if (isOwner(email, env)) return null;
      if (!limit) return NOT_ALLOWED;
      // Only here is it known that this is not the owner.
      const limited = await run(Effect.result(limit(addressOf(request))));
      if (limited._tag === "Failure") return UNAVAILABLE;
      const admission = await run(admitToTrial(await personOf(googleId)));
      if (admission === "open" || admission === "running") return null;
      // Most likely the owner with the wrong account, because nobody else is asked to sign in.
      return admission === "closed" ? NOT_ALLOWED : `trial_${admission}`;
    },
    begins: async (userId: string) => {
      // The owner signs in as before where nobody can try anything.
      if (!limit) return null;
      const accounts = await run(findAccounts(userId));
      const [account] = accounts;
      if (!account) return NOT_ALLOWED;
      if (isOwner(account.email, env)) return null;
      const person = await personOf(account.accountId);
      const { guest, admission } = await run(startTrial(person, userId));
      return guest ? null : `trial_${admission}`;
    },
  };
}

/** Recognizes somebody without saying who they are. Only this installation can make it. */
async function recognize(googleId: string, secret: string): Promise<string> {
  const encoder = new TextEncoder();
  const algorithm = { name: "HMAC", hash: "SHA-256" };
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), algorithm, false, [
    "sign",
  ]);
  const text = encoder.encode(`keepstuff trial of google ${googleId}`);
  return toHex(await crypto.subtle.sign("HMAC", key, text));
}

const trialNotice = Effect.fn("trialNotice")(function* (env: Bindings) {
  const isPossible = canHaveTrials(env) && !inMaintenance(env);
  const notice: TrialNotice = { state: isPossible ? yield* getTrialState() : "closed" };
  return Response.json(notice);
});

/** Whoever signed in with Google in this browser, or null. */
export const googleUser = Effect.fn("googleUser")(function* (request: Request, env: Bindings) {
  // Most requests of an installation without it, or from someone new, end here.
  if (!hasGoogle(env) || !request.headers.get("Cookie")?.includes("keepstuff.session_token=")) {
    return null;
  }
  const signIn = yield* load(request, env);
  const session = yield* Effect.tryPromise({
    try: async () => signIn?.api.getSession({ headers: request.headers }),
    // Signing in again would not help.
    catch: () => new Unavailable({ message: "The sign-in could not be checked. Try again" }),
  });
  if (!session) return null;
  const { id, email, name, image } = session.user;
  return { id, email, name, ...(image && { picture: image }) };
});

/**
 * The way to Google and back, and signing out. Better Auth has many more endpoints. None of them
 * can be reached, because each request to it is one that is listed here.
 */
export const visitSignIn = Effect.fn("visitSignIn")(function* (request: Request, env: Bindings) {
  const visit = `${request.method} ${new URL(request.url).pathname}`;
  if (visit === TRIAL_NOTICE) return yield* Effect.provide(trialNotice(env), storeLayer(env));
  const signIn = [START, CALLBACK, SIGN_OUT].includes(visit) ? yield* load(request, env) : null;
  if (!signIn) return yield* new NotFound({ message: "This endpoint does not exist" });

  if (visit === CALLBACK) {
    // Somebody is looking at this, so a failure needs a page as well.
    const failed = new Response(null, {
      status: 302,
      headers: { Location: `${SIGN_IN_PAGE}?error=${UNAVAILABLE}` },
    });
    return yield* ask(() => signIn.handler(request)).pipe(
      Effect.catch(() => Effect.succeed(failed)),
    );
  }

  yield* requireSameOrigin(request);
  if (visit === SIGN_OUT) {
    // Better Auth says that it worked even if the session is still there.
    yield* attempt(async () => {
      const session = await signIn.api.getSession({ headers: request.headers });
      const { internalAdapter } = await signIn.$context;
      if (session) await internalAdapter.deleteSession(session.session.token);
    });
    return yield* ask(() => signIn.handler(jsonRequest(request, "sign-out", {})));
  }
  const to = pathOnSite(yield* readTo(request), env.SITE_ORIGIN);
  const page = (path: string) => env.SITE_ORIGIN + path;
  const start = {
    provider: "google",
    callbackURL: page(to),
    errorCallbackURL: page(`${SIGN_IN_PAGE}?${new URLSearchParams({ to })}`),
    disableRedirect: true,
  };
  return yield* ask(() => signIn.handler(jsonRequest(request, "sign-in/social", start)));
});

const attempt = <A>(work: () => Promise<A>) =>
  Effect.tryPromise({
    try: work,
    catch: () => new Unavailable({ message: "Signing in is not possible right now. Try again" }),
  });

const ask = (visit: () => Promise<Response>) =>
  attempt(async () => {
    const response = await visit();
    if (response.status >= 500) throw new Error("Better Auth failed");
    // The headers of what it returns may be fixed.
    return new Response(response.body, response);
  });

function jsonRequest(request: Request, endpoint: string, body: object): Request {
  const headers = new Headers(request.headers);
  headers.set("Content-Type", "application/json");
  headers.delete("Content-Length");
  return new Request(new URL(`${SIGN_IN_PATH}/${endpoint}`, request.url), {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
}

/** Anyone may send this, so little of it is read. */
const readTo = Effect.fn("readTo")(function* (request: Request) {
  const text = yield* HttpServerRequest.fromWeb(request).text.pipe(
    Effect.provideService(HttpServerRequest.MaxBodySize, BODY_LIMIT),
    Effect.mapError(() => new InvalidInput({ message: "The request is too large" })),
  );
  const body = yield* Effect.try({
    try: () => JSON.parse(text) as { to?: unknown } | null,
    catch: () => new InvalidInput({ message: "The request is not JSON" }),
  });
  return body?.to;
});

/**
 * The page to go on to, or the first one. With an address of another site, a link could lead people
 * there. One that is too long would not fit into the cookie that it waits in.
 */
function pathOnSite(to: unknown, origin: string): string {
  if (typeof to !== "string" || !URL.canParse(to, origin)) return "/";
  const url = new URL(to, origin);
  const path = url.pathname + url.search;
  const isOurs = url.origin === origin && !path.startsWith("//");
  return isOurs && encodeURIComponent(path).length <= LONGEST_PATH ? path : "/";
}
