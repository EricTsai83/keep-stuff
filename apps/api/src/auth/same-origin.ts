import { Forbidden } from "@keepstuff/core";
import * as Effect from "effect/Effect";

/** Blocks writes that another site makes the owner's browser send. */
export const requireSameOrigin = Effect.fn("requireSameOrigin")(function* (request: Request) {
  if (request.method === "GET" || request.method === "HEAD") return;
  const isSameOrigin = request.headers.get("Origin") === new URL(request.url).origin;
  if (!isSameOrigin || request.headers.get("X-KeepStuff") !== "1") {
    return yield* new Forbidden({ message: "This request did not come from the management UI" });
  }
});
