import { env } from "cloudflare:workers";
import { ACCOUNT_PICTURES, type ErrorBody, managePolicy } from "@keepstuff/core";
import { createMiddleware } from "@tanstack/react-start";
import { DASHBOARD } from "./addresses.ts";
import { ask } from "./services.ts";

/** What may say who somebody is. */
const CREDENTIALS = ["Cf-Access-Jwt-Assertion", "Cookie"];

/**
 * Whether this is the owner. The API Worker decides that, here as with every other request, so there
 * is a single place that knows how people sign in.
 */
function askWho(request: Request): Promise<Response> {
  const headers = new Headers();
  for (const name of CREDENTIALS) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }
  return ask(env.API, new Request(new URL("/admin/api/session", request.url), { headers }));
}

/** For pages that only the owner may open. */
export const ownerOnly = createMiddleware().server(async ({ request, next, context }) => {
  const answer = await askWho(request);
  if (answer.status === 401) return (await toSignIn(answer, request)) ?? answer;
  if (!answer.ok) return answer;

  const result = await next();
  const { headers } = result.response;
  const policy = managePolicy(env.CONTENT_ORIGIN, context.nonce, ACCOUNT_PICTURES);
  headers.set("Content-Security-Policy", policy);
  headers.set("Cache-Control", "private, no-cache");
  return result;
});

/**
 * For the home page. Whoever is signed in, also with a trial, goes straight on to the dashboard. If
 * nobody can say who it is, the home page still works, and this returns null.
 */
export async function pastHome(request: Request): Promise<Response | null> {
  // Most visitors bring nothing that has to be looked at, so they need not wait for an answer.
  if (!CREDENTIALS.some((name) => request.headers.has(name))) return null;
  const answer = await askWho(request);
  await answer.body?.cancel();
  return answer.ok ? leadTo(DASHBOARD) : null;
}

/** For the page where the owner signs in. Another site must not show it as its own. */
export const neverFramed = createMiddleware().server(async ({ next, context }) => {
  const result = await next();
  const policy = managePolicy(env.CONTENT_ORIGIN, context.nonce);
  result.response.headers.set("Content-Security-Policy", policy);
  return result;
});

/** Leads to the page that the API Worker names, if there is one, and from there back to here. */
async function toSignIn(answer: Response, request: Request): Promise<Response | null> {
  const body = (await answer
    .clone()
    .json()
    .catch(() => null)) as Partial<ErrorBody> | null;
  const page = body?.error?.details?.signInPage;
  if (typeof page !== "string") return null;
  const { pathname, search } = new URL(request.url);
  return leadTo(`${page}?${new URLSearchParams({ to: pathname + search })}`);
}

const leadTo = (location: string) =>
  new Response(null, {
    status: 302,
    headers: { Location: location, "Cache-Control": "no-store" },
  });
