import { env } from "cloudflare:workers";
import { type ErrorBody, managePolicy } from "@keepstuff/core";
import { createMiddleware } from "@tanstack/react-start";
import { WELCOME } from "./addresses.ts";
import { ask } from "./services.ts";

/**
 * For pages that only the owner may open. The API Worker decides who that is, here as with every
 * other request, so there is a single place that knows how people sign in.
 */
export const ownerOnly = createMiddleware().server(async ({ request, next, context }) => {
  const headers = new Headers();
  // Either of them may say who it is.
  for (const name of ["Cf-Access-Jwt-Assertion", "Cookie"]) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }
  const session = new Request(new URL("/admin/api/session", request.url), { headers });
  const answer = await ask(env.API, session);
  if (answer.status === 401) return (await toSignIn(answer, request)) ?? answer;
  if (!answer.ok) return answer;

  const result = await next();
  keepPrivate(result.response.headers, context.nonce);
  return result;
});

/** For the page where the owner signs in. Another site must not show it as its own. */
export const neverFramed = createMiddleware().server(async ({ next, context }) => {
  const result = await next();
  keepPrivate(result.response.headers, context.nonce);
  return result;
});

function keepPrivate(headers: Headers, nonce: string) {
  headers.set("Content-Security-Policy", managePolicy(env.CONTENT_ORIGIN, nonce));
  headers.set("Cache-Control", "private, no-cache");
}

/** Leads to the page that the API Worker names, if there is one, and from there back to here. */
async function toSignIn(answer: Response, request: Request): Promise<Response | null> {
  const body = (await answer
    .clone()
    .json()
    .catch(() => null)) as Partial<ErrorBody> | null;
  const page = body?.error?.details?.signInPage;
  if (typeof page !== "string") return null;
  const { pathname, search } = new URL(request.url);
  // Somebody who only typed the name of the site may not know yet what it is.
  if (pathname === "/" && !search) return leadTo(WELCOME);
  const location = `${page}?${new URLSearchParams({ to: pathname + search })}`;
  return leadTo(location);
}

const leadTo = (location: string) =>
  new Response(null, {
    status: 302,
    headers: { Location: location, "Cache-Control": "no-store" },
  });
