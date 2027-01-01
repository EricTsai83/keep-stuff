import type { AppError, Scope, SignIn } from "@keepstuff/core";
import type { Actor, Guest } from "@keepstuff/store";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";

/** Not in wrangler.jsonc on purpose: only a local .dev.vars file may set it. */
type LocalOnly = {
  DEV_USER_EMAIL?: string;
  /** The browser tests need no pictures, and each one starts a browser of its own. */
  DEV_NO_THUMBNAILS?: string;
};
/** Without it, nobody but the owner can come in. See trials.ts. */
type ForGuests = "TRIAL_RATE";
/** Without these, the lists have no pictures. See thumbnails.ts. */
type ForPictures = "THUMBNAILS" | "BROWSER";
type Optional = ForGuests | ForPictures;
export type Bindings = Omit<Env, Optional> & Partial<Pick<Env, Optional>> & LocalOnly;

export const isOwner = (email: string, env: Bindings) =>
  email.toLowerCase() === env.OWNER_EMAIL.toLowerCase();

/** Optional. `pnpm run google` sets all three, and without them there is no such way in. */
export const hasGoogle = (env: Bindings) =>
  !!(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET && env.SIGN_IN_SECRET);

/** The variables and services that Cloudflare hands to the Worker with every request. */
export class WorkerEnv extends Context.Service<WorkerEnv, Bindings>()("keepstuff/WorkerEnv") {}

/** Who makes the request. */
export type Session = {
  readonly actor: Actor;
  /** Null for whoever is signed in, who may do everything the management UI offers them. */
  readonly scopes: readonly Scope[] | null;
  /** How the owner signed in. A token does not say. */
  readonly signIn?: SignIn;
  /** Of whoever signed in with Google. It is only there to be shown to them. */
  readonly email?: string;
  /** The same. Empty for a sign-in from before KeepStuff asked for it. */
  readonly name?: string;
  /** The address of their picture at Google, if they have one. */
  readonly picture?: string;
  /** Set for everybody but the owner. */
  readonly guest?: Guest;
};
export const CurrentGuest = Context.Reference<Guest | null>("keepstuff/Guest", {
  defaultValue: () => null,
});
/** What the owner signed in with. The website offers to sign out where that is up to KeepStuff. */
export const CurrentSignIn = Context.Reference<{
  readonly signIn: SignIn;
  readonly email?: string | undefined;
  readonly name?: string | undefined;
  readonly picture?: string | undefined;
}>("keepstuff/SignIn", {
  defaultValue: () => ({ signIn: "access" }),
});
export class CurrentActor extends Context.Service<CurrentActor, Actor>()("keepstuff/Actor") {}

/** What the rule of an endpoint is held against. Until it is known, nobody may do anything. */
export const Caller = Context.Reference<{
  readonly scopes: Session["scopes"];
  readonly inMaintenance: boolean;
  /** For a guest: counts a change, and fails if that was one too many for a trial. */
  readonly spend: Effect.Effect<void, AppError> | null;
}>("keepstuff/Caller", {
  defaultValue: () => ({ scopes: [], inMaintenance: true, spend: null }),
});

export const inMaintenance = (env: Pick<Env, "MAINTENANCE">) => env.MAINTENANCE === "true";
