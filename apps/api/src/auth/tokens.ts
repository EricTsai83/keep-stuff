import { Unauthorized } from "@keepstuff/core";
import { authenticateToken, findGuest, OWNER_WORKSPACE } from "@keepstuff/store";
import * as Effect from "effect/Effect";
import { type Bindings, inMaintenance, type Session } from "../context.ts";
import { guestLimit } from "../trials.ts";

/** Lets in the CLI and agents, with the scopes their token was given. */
export const requireToken = Effect.fn("requireToken")(function* (request: Request, env: Bindings) {
  const header = request.headers.get("Authorization") ?? "";
  const token = /^Bearer (ks_[\w-]{43})$/.exec(header)?.[1];
  // During a restore, D1 may have gone back to a time before a token was revoked.
  const askJournal = inMaintenance(env);
  const session = token ? yield* authenticateToken(token, { askJournal }) : null;
  if (session?.actor.workspaceId === OWNER_WORKSPACE) return session;
  // Guests have nothing to restore, and wait outside until the installation opens again.
  if (session && guestLimit(env) && !inMaintenance(env)) {
    // Once a trial is over, its tokens are as good as revoked.
    const guest = yield* findGuest(session.actor.workspaceId);
    if (guest) return { ...session, guest } satisfies Session;
  }
  return yield* new Unauthorized({ message: "The API token is missing, wrong or revoked" });
});
