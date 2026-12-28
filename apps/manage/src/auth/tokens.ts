import { AppError, type Scope } from "@keepstuff/core";
import { authenticateToken } from "@keepstuff/store";
import type { MiddlewareHandler } from "hono";
import { type AppEnv, inMaintenance, storeOf } from "../context.ts";

/** Lets in the CLI and agents, with the scopes their token was given. */
export const requireToken: MiddlewareHandler<AppEnv> = async (c, next) => {
  const token = /^Bearer (ks_[\w-]{43})$/.exec(c.req.header("Authorization") ?? "")?.[1];
  // During a restore, D1 may have gone back to a time before a token was revoked.
  const askJournal = inMaintenance(c.env);
  const session = token ? await authenticateToken(storeOf(c), token, { askJournal }) : null;
  if (!session) throw new AppError("UNAUTHORIZED", "The API token is missing, wrong or revoked");
  if (session.recordUse) c.executionCtx.waitUntil(session.recordUse());
  c.set("actor", session.actor);
  c.set("scopes", session.scopes);
  await next();
};

/** Requires one of the given scopes. */
export function requireScope(...allowed: Scope[]): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const scopes = c.get("scopes");
    if (scopes && !allowed.some((scope) => scopes.includes(scope))) {
      const message = `This token does not have the "${allowed.join('" or "')}" permission`;
      throw new AppError("FORBIDDEN", message, { required: allowed });
    }
    await next();
  };
}
