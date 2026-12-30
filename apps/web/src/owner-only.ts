import { env } from "cloudflare:workers";
import { managePolicy } from "@keepstuff/core";
import { createMiddleware } from "@tanstack/react-start";
import { ask } from "./services.ts";

/**
 * For pages that only the owner may open. The API Worker decides who that is, here as with every
 * other request, so there is a single place that knows how people sign in.
 */
export const ownerOnly = createMiddleware().server(async ({ request, next, context }) => {
  const headers = new Headers();
  const assertion = request.headers.get("Cf-Access-Jwt-Assertion");
  if (assertion) headers.set("Cf-Access-Jwt-Assertion", assertion);
  const session = new Request(new URL("/admin/api/session", request.url), { headers });
  const answer = await ask(env.API, session);
  if (!answer.ok) return answer;

  const result = await next();
  const { headers: own } = result.response;
  own.set("Content-Security-Policy", managePolicy(env.CONTENT_ORIGIN, context.nonce));
  own.set("Cache-Control", "private, no-cache");
  return result;
});
