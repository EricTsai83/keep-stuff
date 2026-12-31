import {
  type DuringMaintenance,
  EndpointRule,
  Forbidden,
  Guard,
  type Scope,
  toInvalidInput,
  Unavailable,
} from "@keepstuff/core";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { HttpApiSchemaError } from "effect/http-api/HttpApiError";
import * as Layer from "effect/Layer";
import { Caller } from "./context.ts";

/** Runs before the input is checked, so a caller without permission learns nothing about it. */
export const guard = Layer.succeed(Guard, (handler, { endpoint }) =>
  Effect.gen(function* () {
    const { scopes, inMaintenance, spend } = yield* Caller;
    const rule = Context.getUnsafe(endpoint.annotations, EndpointRule);
    // Comes first, as no other token would help either.
    if (spend && rule.forGuests === "never") {
      const message = "Only the owner can do that here. It works in a KeepStuff of your own";
      return yield* new Forbidden({ message, details: { limit: "guest" } });
    }
    if (scopes) yield* requireScope(scopes, rule.scopes);
    yield* checkMaintenance(rule.duringMaintenance, inMaintenance, scopes ?? []);
    if (spend && rule.forGuests === "counted") yield* spend;
    return yield* Effect.mapError(handler, (error) =>
      isInputError(error) ? toInvalidInput(error.cause) : error,
    );
  }),
);

/** An answer that does not fit its own schema is KeepStuff's mistake, not the caller's. */
const isInputError = (error: unknown): error is HttpApiSchemaError =>
  HttpApiSchemaError.is(error) && error.kind !== "Body" && error.kind !== "ResponseHeaders";

/** Requires one of the allowed scopes. */
const requireScope = Effect.fnUntraced(function* (
  scopes: readonly Scope[],
  allowed: readonly Scope[],
) {
  if (allowed.some((scope) => scopes.includes(scope))) return;
  const message = `This token does not have the "${allowed.join('" or "')}" permission`;
  return yield* new Forbidden({ message, details: { required: allowed } });
});

const checkMaintenance = Effect.fnUntraced(function* (
  rule: DuringMaintenance,
  inMaintenance: boolean,
  scopes: readonly Scope[],
) {
  if (typeof rule === "object") {
    if (inMaintenance) return;
    return yield* new Forbidden({ message: `Turn on maintenance mode before ${rule.onlyFor}` });
  }
  const isOpen = rule === "open" || (rule === "restore" && scopes.includes("restore"));
  if (inMaintenance && !isOpen) {
    return yield* new Unavailable({ message: "Maintenance is in progress. Try again later" });
  }
});
