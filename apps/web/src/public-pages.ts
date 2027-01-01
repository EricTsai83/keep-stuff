import { WorkerEntrypoint } from "cloudflare:workers";
import { matchesEtag, type SharedPage } from "@keepstuff/core";
import { HOME, PRIVACY } from "./addresses.ts";
import { TRIAL_STATE } from "./read-public.ts";
import { render } from "./render.ts";
import { ask } from "./services.ts";

/** What a page is made from: a document of another Worker, or nothing. */
type Source = { from: "API" | "CONTENT"; path: string } | null;

const TRIAL: Source = { from: "API", path: TRIAL_STATE };
const LIST: Source = { from: "CONTENT", path: "/explore/index.json" };
const SOURCES = new Map<string, Source>([
  [HOME, TRIAL],
  ["/sign-in", TRIAL],
  ["/explore", LIST],
  ["/explore/", LIST],
  [PRIVACY, null],
]);
/** Any other way to write an address is for the router, which leads to this one. */
const SHARE_PAGE = /^\/a\/[^/%]+$/;

/** Returns undefined for everything that is not a page for everyone. */
function sourceOf({ pathname, search }: URL): Source | undefined {
  if (SHARE_PAGE.test(pathname))
    return { from: "CONTENT", path: `${pathname}/latest.json${search}` };
  return SOURCES.get(pathname);
}

export const isPublicPage = (url: URL) => sourceOf(url) !== undefined;

/** Asks for a page without saying who wants it, as the answer is for everyone. */
export function publicPage({ url, headers }: Request, { exports }: ExecutionContext) {
  const known = headers.get("If-None-Match");
  return exports.PublicPages.fetch(url, {
    // Where a page leads is for the browser.
    redirect: "manual",
    headers: { Accept: "text/html", ...(known && { "If-None-Match": known }) },
  });
}

/**
 * The pages that look the same to everyone. To make one takes more time than the free plan allows for
 * a request, so Cloudflare keeps them: https://developers.cloudflare.com/workers/cache/
 *
 * It still asks here each time (`no-cache`). This looks up what the page is made from, and if that is
 * as before, says so without making the page. So a page that is not shared any more is gone at once.
 */
export class PublicPages extends WorkerEntrypoint<Env> {
  override async fetch(request: Request): Promise<Response> {
    const { env } = this;
    const source = sourceOf(new URL(request.url)) ?? null;
    const answer =
      source && (await ask(env[source.from], new Request(env.SITE_ORIGIN + source.path)));
    const body = (await answer?.text()) ?? "";

    const isThere = source?.from !== "CONTENT" || !!answer?.ok;
    const hash = await digest("hex", `${env.VERSION.id} ${answer?.status} ${body}`);
    // Weak, as Start writes into a page when it was made. Nothing else differs.
    const etag = `W/"${hash}"`;
    // Who has the address may read a page shared by link, but nobody else should keep it.
    const isForEveryone =
      !isThere ||
      !source?.path.startsWith("/a/") ||
      (JSON.parse(body) as SharedPage).visibility === "public";
    const kept = { ETag: etag, "Cache-Control": isForEveryone ? "no-cache" : "private, no-cache" };
    if (isThere && matchesEtag(request.headers.get("If-None-Match"), `"${hash}"`)) {
      return new Response(null, { status: 304, headers: kept });
    }

    const nonce = crypto.randomUUID();
    const page = await render(request, env, {
      nonce,
      answer: answer ? new Response(body, answer) : undefined,
    });
    if (page.status !== 200) return page;
    const response = await withHashes(page, nonce);
    for (const [name, value] of Object.entries(kept)) response.headers.set(name, value);
    return response;
  }
}

/**
 * A nonce is only good for one answer, and this one is for many. So the policy names the scripts by
 * their content instead. Only those that Start has written have the nonce, which nobody else knew.
 */
async function withHashes(page: Response, nonce: string): Promise<Response> {
  const html = await page.text();
  const mark = ` nonce="${nonce}"`;
  const hashes = new Set<string>();
  for (const [, attributes = "", script = ""] of html.matchAll(
    /<script\b([^>]*)>([\s\S]*?)<\/script>/g,
  )) {
    if (!attributes.includes(mark) || /\ssrc=/.test(attributes)) continue;
    hashes.add(`'sha256-${await digest("base64", script)}'`);
  }
  const unmarked = html
    // Start reads it in the browser, for scripts that it adds there.
    .replace(`<meta property="csp-nonce" content="${nonce}"/>`, "")
    .replaceAll(mark, "");
  const response = new Response(unmarked, page);
  const policy = page.headers.get("Content-Security-Policy") ?? "";
  const named = policy.replace(`'nonce-${nonce}'`, [...hashes].join(" "));
  response.headers.set("Content-Security-Policy", named);
  return response;
}

async function digest(encoding: "hex" | "base64", text: string): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Buffer.from(hash).toString(encoding);
}
