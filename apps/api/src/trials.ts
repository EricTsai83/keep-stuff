import { TRIAL, type TrialsStatus, Unavailable } from "@keepstuff/core";
import { getTrialSettings, listTrials } from "@keepstuff/store";
import * as Effect from "effect/Effect";
import { type Bindings, hasGoogle } from "./context.ts";

/**
 * Fails for whoever asks too often. `who` is a guest, or an address on the internet. Never ask this
 * about the owner, who must get in also when others at the same address ask too often.
 */
export type Limit = (who: string) => Effect.Effect<void, Unavailable>;

/** The limit on what guests ask for, or null. Without one, nobody but the owner may come in. */
export function guestLimit({ TRIAL_RATE }: Bindings): Limit | null {
  if (!TRIAL_RATE) return null;
  return Effect.fn("limitRequests")(function* (who: string) {
    const answer = yield* Effect.tryPromise({
      try: () => TRIAL_RATE.limit({ key: who }),
      catch: () => new Unavailable({ message: "KeepStuff is not available right now. Try again" }),
    });
    if (answer.success) return;
    return yield* new Unavailable({ message: "Too many requests. Try again in a minute" });
  });
}

/** Cloudflare says where a request came from. It is only counted, and not kept anywhere. */
export const addressOf = (request: Request) =>
  `address ${request.headers.get("CF-Connecting-IP") ?? ""}`;

/** Whether people could try KeepStuff here at all, if the owner wants them to. */
export const canHaveTrials = (env: Bindings) => guestLimit(env) !== null && hasGoogle(env);

/** What the owner sees. */
export const trialsStatus = Effect.fn("trialsStatus")(function* (env: Bindings) {
  if (!canHaveTrials(env)) {
    const none: TrialsStatus = {
      isAvailable: false,
      isOpen: false,
      seats: TRIAL.seats,
      trials: [],
    };
    return none;
  }
  const status: TrialsStatus = {
    isAvailable: true,
    ...(yield* getTrialSettings()),
    trials: yield* listTrials(),
  };
  return status;
});
