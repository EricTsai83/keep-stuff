import { env } from "cloudflare:workers";
import { MAINTENANCE_HEADER, type TrialNotice, type TrialState } from "@keepstuff/core";
import { notFound } from "@tanstack/react-router";
import { createServerOnlyFn, getGlobalStartContext } from "@tanstack/react-start";
import { setResponseHeader, setResponseStatus } from "@tanstack/react-start/server";
import { ask } from "./services.ts";

/** What this page is made from. If public-pages.ts has asked already, it must be that answer. */
const answerTo = (service: Fetcher, path: string) =>
  getGlobalStartContext()?.answer ?? ask(service, new Request(env.SITE_ORIGIN + path));

/** Where the API Worker says whether somebody new can try KeepStuff here. */
export const TRIAL_STATE = "/api/auth/trial";

/** Why there is nothing to show right now, although the address may be right. */
export type Outage = "closed" | "unavailable";
type Answer<T> = { data: T; outage: null } | { data: null; outage: Outage };

/**
 * One of the documents that the content Worker has for everyone, for a page made from it. The page
 * has the same status, so that nobody takes an outage for a page that is gone.
 */
export const readPublic = createServerOnlyFn(async <T>(path: string): Promise<Answer<T>> => {
  const response = await answerTo(env.CONTENT, path);
  if (response.ok) return { data: (await response.json()) as T, outage: null };
  await response.body?.cancel();
  if (response.status === 404) throw notFound();
  const isClosed = response.headers.has(MAINTENANCE_HEADER);
  setResponseStatus(503);
  setResponseHeader("Retry-After", "30");
  if (isClosed) setResponseHeader(MAINTENANCE_HEADER, "true");
  return { data: null, outage: isClosed ? "closed" : "unavailable" };
});

/**
 * Whether somebody new can try KeepStuff here right now. If the API Worker cannot say so, or is an
 * older one, there is nothing to offer.
 */
export const trialState = createServerOnlyFn(async (): Promise<TrialState> => {
  const response = await answerTo(env.API, TRIAL_STATE);
  const notice = response.ok
    ? ((await response.json().catch(() => null)) as Partial<TrialNotice> | null)
    : null;
  if (!response.ok) await response.body?.cancel();
  return notice?.state === "open" || notice?.state === "full" ? notice.state : "closed";
});

export const siteOrigin = createServerOnlyFn(() => env.SITE_ORIGIN);
