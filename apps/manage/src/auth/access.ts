import { AppError } from "@keepstuff/core";
import type { MiddlewareHandler } from "hono";
import { createRemoteJWKSet, errors, type JWTVerifyGetKey, jwtVerify } from "jose";
import type { AppContext, AppEnv } from "../context.ts";

/** Stands for the only workspace of the first release. */
const OWNER_WORKSPACE = "default";

/** Returns the keys that Cloudflare Access signs with, for a team domain. */
export type AccessKeys = (teamDomain: string) => JWTVerifyGetKey;

const keySets = new Map<string, JWTVerifyGetKey>();

/** The key set caches Cloudflare's public keys, so it is shared between requests. */
export const remoteAccessKeys: AccessKeys = (teamDomain) => {
  let keys = keySets.get(teamDomain);
  if (!keys) {
    keys = createRemoteJWKSet(new URL("/cdn-cgi/access/certs", teamDomain));
    keySets.set(teamDomain, keys);
  }
  return keys;
};

/**
 * Lets the owner in. Cloudflare Access already asks for a sign-in at the edge. Checking its
 * token here as well keeps the UI closed if Access is ever removed or misconfigured.
 */
export function requireOwner(accessKeys: AccessKeys): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const email = devUser(c) ?? (await accessUser(c, accessKeys));
    if (email.toLowerCase() !== c.env.OWNER_EMAIL.toLowerCase()) {
      throw new AppError("FORBIDDEN", "This account cannot use this installation");
    }
    c.set("actor", { workspaceId: OWNER_WORKSPACE, name: email });
    c.set("scopes", null);
    await next();
  };
}

/** Cloudflare routes requests by host name, so a deployed Worker never sees localhost. */
function devUser(c: AppContext): string | null {
  const isLocal = new URL(c.req.url).hostname === "localhost";
  return (isLocal && c.env.DEV_USER_EMAIL) || null;
}

async function accessUser(c: AppContext, accessKeys: AccessKeys): Promise<string> {
  const { ACCESS_TEAM_DOMAIN: teamDomain, ACCESS_AUD: audience } = c.env;
  const token = c.req.header("Cf-Access-Jwt-Assertion");
  if (!token || !teamDomain || !audience) throw new AppError("UNAUTHORIZED", "Sign in first");
  try {
    const { payload } = await jwtVerify(token, accessKeys(teamDomain), {
      issuer: teamDomain,
      audience,
      requiredClaims: ["exp"],
    });
    if (typeof payload.email === "string") return payload.email;
  } catch (error) {
    console.warn({ event: "access_token_rejected", error: String(error) });
    // Signing in again does not help while Cloudflare's keys cannot be fetched.
    if (isKeyOutage(error)) {
      throw new AppError("UNAVAILABLE", "The sign-in could not be checked. Try again");
    }
  }
  throw new AppError("UNAUTHORIZED", "Sign in again");
}

/** The keys could not be fetched: a network error, a timeout, or an answer other than 200. */
const isKeyOutage = (error: unknown) =>
  !(error instanceof errors.JOSEError) ||
  error instanceof errors.JWKSTimeout ||
  error.code === "ERR_JOSE_GENERIC";

/** Blocks writes that another site makes the owner's browser send. */
export const requireSameOrigin: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (c.req.method !== "GET" && c.req.method !== "HEAD") {
    const sameOrigin = c.req.header("Origin") === new URL(c.req.url).origin;
    if (!sameOrigin || c.req.header("X-KeepStuff") !== "1") {
      throw new AppError("FORBIDDEN", "This request did not come from the management UI");
    }
  }
  await next();
};
