import * as D1Client from "@effect/sql-d1/D1Client";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { Bucket } from "./bucket.ts";
import { CurrentTerms, type Guest, termsOf } from "./terms.ts";

/** The two places KeepStuff keeps data: records in D1 and files in R2. */
export type Store = D1Client.D1Client | Bucket;

/**
 * Make a new one for every request. The client remembers prepared statements, and work that waits
 * for another request's statement would go on in that request, which Workers do not allow.
 */
export const storeLayer = (bindings: { readonly DB: D1Database; readonly BUCKET: R2Bucket }) =>
  Layer.merge(D1Client.layer({ db: bindings.DB }), Layer.succeed(Bucket, bindings.BUCKET));

/**
 * Whatever is done for somebody else than the owner has to go through here. Otherwise the terms of
 * the owner apply, who may use every file and has no limits.
 */
export const asGuest =
  (guest: Guest) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.provideService(effect, CurrentTerms, termsOf(guest));
