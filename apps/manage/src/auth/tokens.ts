import { Unauthorized } from "@keepstuff/core";
import { authenticateToken } from "@keepstuff/store";
import * as Effect from "effect/Effect";
import { inMaintenance } from "../context.ts";

/** Lets in the CLI and agents, with the scopes their token was given. */
export const requireToken = Effect.fn("requireToken")(function* (request: Request, env: Env) {
  const header = request.headers.get("Authorization") ?? "";
  const token = /^Bearer (ks_[\w-]{43})$/.exec(header)?.[1];
  // During a restore, D1 may have gone back to a time before a token was revoked.
  const askJournal = inMaintenance(env);
  const session = token ? yield* authenticateToken(token, { askJournal }) : null;
  if (session) return session;
  return yield* new Unauthorized({ message: "The API token is missing, wrong or revoked" });
});
