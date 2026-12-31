import type { Scope, SignIn } from "@keepstuff/core";
import type { Actor } from "@keepstuff/store";
import * as Context from "effect/Context";

/** Not in wrangler.jsonc on purpose: only a local .dev.vars file may set it. */
type LocalOnly = { DEV_USER_EMAIL?: string };
export type Bindings = Env & LocalOnly;

export const isOwner = (email: string, env: Bindings) =>
  email.toLowerCase() === env.OWNER_EMAIL.toLowerCase();

/** The variables and services that Cloudflare hands to the Worker with every request. */
export class WorkerEnv extends Context.Service<WorkerEnv, Bindings>()("keepstuff/WorkerEnv") {}

/** Who makes the request. */
export type Session = {
  readonly actor: Actor;
  /** Null for the signed-in owner, who may do everything the management UI offers. */
  readonly scopes: readonly Scope[] | null;
  /** How the owner signed in. A token does not say. */
  readonly signIn?: SignIn;
};
/** What the owner signed in with. The website offers to sign out where that is up to KeepStuff. */
export const CurrentSignIn = Context.Reference<SignIn>("keepstuff/SignIn", {
  defaultValue: () => "access",
});
export class CurrentActor extends Context.Service<CurrentActor, Actor>()("keepstuff/Actor") {}

/** What the rule of an endpoint is held against. Until it is known, nobody may do anything. */
export const Caller = Context.Reference<{
  readonly scopes: Session["scopes"];
  readonly inMaintenance: boolean;
}>("keepstuff/Caller", { defaultValue: () => ({ scopes: [], inMaintenance: true }) });

export const inMaintenance = (env: Env) => env.MAINTENANCE === "true";
