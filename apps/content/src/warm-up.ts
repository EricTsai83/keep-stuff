/**
 * The first run of any code is many times slower than the next, and on the free plan a request may
 * use only 10 ms. With few readers, many requests are the first one of a new copy. So each copy of the
 * public Worker answers these made-up requests while it starts, which has a limit of its own.
 *
 * No data is involved: this database gives the same row to every question.
 */
const ROW = {
  id: "warm-up",
  shareKey: "warm-up",
  visibility: "public",
  version: 1,
  title: "",
  summary: "",
  tags: "[]",
  publishedAt: "2026-01-01T00:00:00.000Z",
  r2Key: "",
  sha256: "warm-up",
  size: 0,
  mediaType: "text/html",
};
const STATEMENT = {
  bind: () => STATEMENT,
  all: async () => ({ success: true, results: [ROW], meta: {} }),
};

const SITE_ORIGIN = "https://site.invalid";
const CONTENT_ORIGIN = "https://content.invalid";
const ENV = {
  DB: { prepare: () => STATEMENT },
  BUCKET: {},
  SITE_ORIGIN,
  CONTENT_ORIGIN,
  MAINTENANCE: "false",
  PREVIEW_SIGNING_KEY: "",
} as unknown as Env;
const CONTEXT = { waitUntil: () => {} } as unknown as ExecutionContext;

/** Returns the status of each answer. */
export async function warmUp(
  answer: (request: Request, env: Env, context: ExecutionContext) => Promise<Response>,
): Promise<number[]> {
  // Neither storage nor an answer with a body is possible during the start. A reader who has the
  // latest content already gets an answer without one.
  const headers = { "If-None-Match": "*" };
  const requests = [
    new Request(`${SITE_ORIGIN}/a/warm-up/latest.json`, { headers }),
    new Request(`${CONTENT_ORIGIN}/a/warm-up/v/1/`, { headers }),
  ];
  const statuses: number[] = [];
  for (const request of requests) {
    const response = await answer(request, ENV, CONTEXT);
    statuses.push(response.status);
  }
  return statuses;
}
