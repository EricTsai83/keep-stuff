import { Forbidden, type SignIn, Unauthorized, Unavailable } from "@keepstuff/core";
import { findGuestOf, OWNER_WORKSPACE } from "@keepstuff/store";
import * as Clock from "effect/Clock";
import * as Console from "effect/Console";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Signature from "effect/crypto/Signature";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import type { JoseError } from "effect/jose/JoseError";
import * as Jwks from "effect/jose/Jwks";
import * as Jwt from "effect/jose/Jwt";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import { type Bindings, hasGoogle, inMaintenance, isOwner, type Session } from "../context.ts";
import { guestLimit } from "../trials.ts";
import { googleUser } from "./google.ts";
import { SIGN_IN_PAGE } from "./paths.ts";

/** Returns the keys that Cloudflare Access signs with, for a team domain. */
export type AccessKeys = (teamDomain: string) => Jwks.Jwks["Service"];

const MAX_AGE_MS = 10 * 60 * 1000;
/** An unknown key may be a new one, but not more often than this. */
const COOLDOWN_MS = 30 * 1000;
type KeySet = {
  readonly keys: Jwks.Jwks["Service"];
  readonly scope: Scope.Closeable;
  readonly fetchedAt: number;
  /** Which fetch it is from, because an earlier one may be answered later. */
  readonly fetch: number;
};
const keySets = new Map<string, KeySet>();
let fetches = 0;

/**
 * Cloudflare's public keys, shared between requests once they are here. Effect's own remote key
 * set is not kept for longer than one fetch, because it lets a request wait for the fetch of
 * another one. In a Worker that fetch ends with its request, and the others would wait forever.
 */
export const remoteAccessKeys: AccessKeys = (teamDomain) => ({
  resolve: Effect.fn("resolveAccessKey")(function* (selection) {
    const now = yield* Clock.currentTimeMillis;
    const known = keySets.get(teamDomain);
    const age = known ? now - known.fetchedAt : Number.POSITIVE_INFINITY;
    if (known && age < MAX_AGE_MS) {
      const key = known.keys.resolve(selection);
      if (age < COOLDOWN_MS) return yield* key;
      const found = yield* Effect.option(key);
      if (found._tag === "Some") return found.value;
    }

    const fetch = ++fetches;
    const fetchWith = Effect.fnUntraced(function* (scope: Scope.Closeable) {
      const keys = yield* Jwks.makeRemote({
        url: new URL("/cdn-cgi/access/certs", teamDomain).href,
        // The age is checked above, so what was fetched never fetches again by itself.
        timeToLive: "1 day",
        cooldown: "1 day",
      }).pipe(Effect.provide(keyClient), Scope.provide(scope));
      const found = yield* Effect.result(keys.resolve(selection));
      const latest = keySets.get(teamDomain);
      if (latest && latest.fetch > fetch) return yield* latest.keys.resolve(selection);
      if (found._tag === "Success" || !isKeyOutage(found.failure)) {
        keySets.set(teamDomain, { keys, scope, fetchedAt: now, fetch });
        if (latest) yield* Scope.close(latest.scope, Exit.void);
      }
      return yield* Effect.fromResult(found);
    });
    // The keys can only be used while their scope is open. That of a fetch that brought none ends
    // here, and so does the fetch if nobody waits for it any more.
    return yield* Effect.acquireUseRelease(Scope.make(), fetchWith, (scope, exit) =>
      keySets.get(teamDomain)?.scope === scope ? Effect.void : Scope.close(scope, exit),
    );
  }),
});

/** Following a redirect could fetch the keys from somewhere else. */
const keyClient = FetchHttpClient.layer.pipe(
  Layer.provide(Layer.succeed(FetchHttpClient.RequestInit, { redirect: "manual" })),
);
const signatures = Signature.layerWebCrypto.pipe(Layer.provide(SecureRandom.layerWebCrypto));

/** The keys could not be fetched: a network error, a timeout, or an answer other than 200. */
const isKeyOutage = ({ reason }: JoseError) => reason._tag === "KeySetUnavailable";

/**
 * Lets the owner in, who signed in with Google here or, where it is set up, with Cloudflare Access
 * before the request came here. Access already asks at the edge. Checking its token here as well
 * keeps the UI closed if Access is ever removed or misconfigured. Anybody else has to be a guest, and
 * `guest` then says so.
 */
export const authenticateVisitor = Effect.fn("authenticateVisitor")(function* (
  request: Request,
  env: Bindings,
  accessKeys: AccessKeys,
) {
  const ownerWith = (signIn: SignIn, name: string): Session => ({
    actor: { workspaceId: OWNER_WORKSPACE, name },
    scopes: null,
    signIn,
  });
  const google = yield* Effect.result(googleUser(request, env));
  // Whoever was the owner when they signed in may not be any more, and has to sign in again.
  if (google._tag === "Success" && google.success !== null) {
    const { id, ...shown } = google.success;
    if (isOwner(shown.email, env)) return { ...ownerWith("google", shown.email), ...shown };
    const guest = yield* guestOf(id, env);
    if (guest) return { ...guest, ...shown };
  }

  const withAccess = Effect.gen(function* () {
    const email = devUser(request, env) ?? (yield* accessUser(request, env, accessKeys));
    if (!isOwner(email, env)) {
      return yield* new Forbidden({ message: "This account cannot use this installation" });
    }
    return ownerWith("access", email);
  });
  // One way in is enough, so the other may be out of order. If neither leads in, that may be why.
  return yield* google._tag === "Failure"
    ? Effect.mapError(withAccess, () => google.failure)
    : withAccess;
});

/** Their address, name and picture stay with the sign-in, and out of what they make. */
const guestOf = Effect.fn("guestOf")(function* (userId: string, env: Bindings) {
  const guest = guestLimit(env) ? yield* findGuestOf(userId) : null;
  if (!guest) return null;
  if (inMaintenance(env)) {
    return yield* new Unavailable({ message: "Maintenance is in progress. Try again later" });
  }
  const actor = { workspaceId: guest.id, name: "guest" };
  return { actor, scopes: null, signIn: "google", guest } satisfies Session;
});

/** Cloudflare routes requests by host name, so a deployed Worker never sees localhost. */
function devUser(request: Request, env: Bindings): string | null {
  const isLocal = new URL(request.url).hostname === "localhost";
  return (isLocal && env.DEV_USER_EMAIL) || null;
}

const ACCESS_HEADER = "Cf-Access-Jwt-Assertion";
const AccessClaims = Schema.Struct({ email: Schema.String });

const accessUser = Effect.fn("accessUser")(function* (
  request: Request,
  env: Bindings,
  accessKeys: AccessKeys,
) {
  const { ACCESS_TEAM_DOMAIN: teamDomain, ACCESS_AUD: audience } = env;
  const token = request.headers.get(ACCESS_HEADER);
  if (!token || !teamDomain || !audience) {
    // Tells the website where to send them.
    const details = hasGoogle(env) ? { signInPage: SIGN_IN_PAGE } : undefined;
    return yield* new Unauthorized({ message: "Sign in first", ...(details && { details }) });
  }
  const { claims } = yield* Jwt.verifyWithKeySet(AccessClaims, token, {
    algorithms: ["RS256"],
    issuer: teamDomain,
    audience,
    requiredClaims: ["exp"],
  }).pipe(
    Effect.provideService(Jwks.Jwks, accessKeys(teamDomain)),
    Effect.provide(signatures),
    Effect.tapError((error) =>
      Console.warn({ event: "access_token_rejected", error: String(error) }),
    ),
    Effect.mapError((error) =>
      // Signing in again does not help while Cloudflare's keys cannot be fetched.
      error._tag === "JoseError" && isKeyOutage(error)
        ? new Unavailable({ message: "The sign-in could not be checked. Try again" })
        : new Unauthorized({ message: "Sign in again" }),
    ),
  );
  return claims.email;
});
