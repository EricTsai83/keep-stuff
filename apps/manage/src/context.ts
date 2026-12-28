import type { Scope } from "@keepstuff/core";
import type { Actor, Store } from "@keepstuff/store";
import type { Context } from "hono";

/** Not in wrangler.jsonc on purpose: only a local .dev.vars file may set it. */
type LocalOnly = { DEV_USER_EMAIL?: string };

export type AppEnv = {
  Bindings: Env & LocalOnly;
  Variables: {
    actor: Actor;
    /** Null for the signed-in owner, who may do everything the management UI offers. */
    scopes: Scope[] | null;
  };
};

export type AppContext = Context<AppEnv>;

export const storeOf = (c: AppContext): Store => ({ db: c.env.DB, bucket: c.env.BUCKET });
export const inMaintenance = (env: Env) => env.MAINTENANCE === "true";
