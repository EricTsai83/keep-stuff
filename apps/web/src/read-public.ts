import { env } from "cloudflare:workers";
import { MAINTENANCE_HEADER } from "@keepstuff/core";
import { notFound } from "@tanstack/react-router";
import { createServerOnlyFn } from "@tanstack/react-start";
import { setResponseHeader, setResponseStatus } from "@tanstack/react-start/server";
import { ask } from "./services.ts";

/** Why there is nothing to show right now, although the address may be right. */
export type Outage = "closed" | "unavailable";
type Answer<T> = { data: T; outage: null } | { data: null; outage: Outage };

/**
 * One of the documents that the content Worker has for everyone, for a page made from it. The page
 * has the same status, so that nobody takes an outage for a page that is gone.
 */
export const readPublic = createServerOnlyFn(async <T>(path: string): Promise<Answer<T>> => {
  const response = await ask(env.CONTENT, new Request(env.SITE_ORIGIN + path));
  if (response.ok) return { data: (await response.json()) as T, outage: null };
  await response.body?.cancel();
  if (response.status === 404) throw notFound();
  const isClosed = response.headers.has(MAINTENANCE_HEADER);
  setResponseStatus(503);
  setResponseHeader("Retry-After", "30");
  if (isClosed) setResponseHeader(MAINTENANCE_HEADER, "true");
  return { data: null, outage: isClosed ? "closed" : "unavailable" };
});

export const siteOrigin = createServerOnlyFn(() => env.SITE_ORIGIN);
