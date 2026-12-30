import {
  httpsLocation,
  MAINTENANCE_HEADER,
  type Origins,
  previewPath,
  sharedFrameAncestors,
  sharePath,
  verifyPreviewToken,
  versionPath,
} from "@keepstuff/core";
import {
  findPreviewFile,
  findSharedFile,
  findSharedItem,
  findSharedManifest,
  isDraftReplaced,
  listPublicItems,
  listSharedVersions,
  type PublicFile,
  type Store,
  storeLayer,
} from "@keepstuff/store";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import { type ServeOptions, serveFile } from "./files.ts";
import { homePage } from "./home-page.ts";
import { html } from "./html.ts";
import { indexDocument, jsonResponse, manifestDocument, versionsDocument } from "./json.ts";
import { messagePage } from "./page.ts";
import { parseContentRoute, parseSiteRoute, type SiteRoute, splitCalm } from "./routes.ts";
import { sharePage } from "./share-page.ts";
import { warmUp } from "./warm-up.ts";

export default {
  async fetch(request, env, context): Promise<Response> {
    const response = await answer(request, env, context);
    return request.method === "HEAD" ? new Response(null, response) : response;
  },
} satisfies ExportedHandler<Env>;

async function answer(request: Request, env: Env, context: ExecutionContext): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response(null, { status: 405, headers: { Allow: "GET, HEAD" } });
  }
  const origins = { site: env.SITE_ORIGIN, content: env.CONTENT_ORIGIN };
  if (env.MAINTENANCE === "true") {
    const closed = later(origins, {
      icon: "wrench",
      title: "Closed for maintenance",
      text: "Links will work again afterwards.",
    });
    closed.headers.set(MAINTENANCE_HEADER, "true");
    return closed;
  }

  const secure = httpsLocation(request.url, origins.content);
  if (secure) return redirect(secure);
  return Effect.runPromise(
    respond(request, origins, env, context).pipe(
      Effect.map((response) => response ?? notFound(origins)),
      // Never fall back to an answer that skipped the access check.
      Effect.catchCause((cause) => {
        console.error({ event: "request_failed", error: Cause.pretty(cause) });
        return Effect.succeed(unavailable(origins));
      }),
      Effect.provide(storeLayer(env)),
    ),
  );
}

/** What the reader gets, or null when there is nothing they may see. */
type Answer = Effect.Effect<Response | null, unknown, Store>;

/**
 * The management Worker passes on the site's public pages. Splitting by host name keeps author-made
 * files off the host where the owner is signed in. Any other address, plain HTTP included, gets
 * nothing.
 */
function respond(request: Request, origins: Origins, env: Env, context: ExecutionContext): Answer {
  const url = new URL(request.url);
  if (url.origin === origins.site) return handleSite(parseSiteRoute(url), url, request, origins);
  if (url.origin === origins.content) return handleContent(url, request, origins, env, context);
  return Effect.succeed(null);
}

const handleSite = Effect.fnUntraced(function* (
  route: SiteRoute | null,
  url: URL,
  request: Request,
  origins: Origins,
) {
  switch (route?.type) {
    case undefined:
      return null;
    case "home":
      return homePage(origins, yield* listPublicItems());
    case "index":
      return yield* jsonResponse(request, indexDocument(origins, yield* listPublicItems()));
    case "share": {
      const item = yield* findSharedItem(route.address);
      if (!item) return null;
      // Links from before the key moved to the query. The address bar gets the current form.
      const isCurrent = url.pathname === new URL(sharePath(item), url).pathname;
      return isCurrent ? sharePage(origins, item) : redirect(sharePath(item));
    }
    case "versions": {
      const versions = yield* listSharedVersions(route.address);
      const [latest] = versions;
      if (!latest) return null;
      const document = versionsDocument(origins, latest.id, versions);
      return yield* jsonResponse(request, document, { visibility: latest.visibility });
    }
  }
});

const handleContent = Effect.fnUntraced(function* (
  url: URL,
  request: Request,
  origins: Origins,
  env: Env,
  context: ExecutionContext,
) {
  const { calm, prefix, page } = splitCalm(url);
  const route = parseContentRoute(page);
  const serve = (file: PublicFile, options: Omit<ServeOptions, "calm">) =>
    serveFile(request, context, file, { ...options, calm });
  switch (route?.type) {
    case undefined:
      return null;
    case "redirect":
      return redirect(prefix + route.location);
    case "manifest": {
      const manifest = yield* findSharedManifest({ name: route.name, key: null }, route.version);
      if (!manifest) return null;
      const document = manifestDocument(origins, manifest);
      const response = yield* jsonResponse(request, document, { visibility: manifest.visibility });
      if (calm) response.headers.set("X-Robots-Tag", "noindex");
      return response;
    }
    case "file": {
      const address = { name: route.name, key: null };
      const file = yield* findSharedFile(address, route.version, route.path);
      if (!file) return null;
      return yield* serve(file, {
        baseUrl: origins.content + prefix + versionPath(route.name, route.version),
        frameAncestors: sharedFrameAncestors(origins.site),
        cacheControl: "no-cache",
        noindex: file.visibility !== "public" || !!calm,
      });
    }
    case "preview": {
      const now = (yield* Clock.currentTimeMillis) / 1000;
      const claims = yield* verifyPreviewToken(route.token, env.PREVIEW_SIGNING_KEY, now);
      if (!claims) return expired(origins);
      const file = yield* findPreviewFile(claims, route.path);
      if (!file) return (yield* isDraftReplaced(claims)) ? replaced(origins) : null;
      return yield* serve(file, {
        baseUrl: origins.content + prefix + previewPath(route.token),
        frameAncestors: origins.site,
        cacheControl: "no-store",
        noindex: true,
      });
    }
  }
});

const redirect = (location: string) =>
  new Response(null, {
    status: 302,
    headers: { Location: location, "Cache-Control": "no-store" },
  });

/** The same answer whether a page never existed, is private, or was withdrawn. */
const notFound = (origins: Origins) =>
  messagePage(origins, 404, {
    icon: "gone",
    title: "This page isn’t available",
    text: "The link may be incomplete, or the author stopped sharing it. Ask them for the full link.",
  });

/** Only the author gets there, from a page that was open for too long. */
const expired = (origins: Origins) =>
  messagePage(origins, 404, {
    icon: "gone",
    title: "This preview has expired",
    text: "Open the page again from your library.",
  });

/** The management UI then offers the new one. See `Page` there. */
function replaced(origins: Origins): Response {
  const head = html`<script src="/_keepstuff/replaced.js"></script>`;
  const title = "This draft has been replaced";
  const text = "Press Update to see the latest.";
  return messagePage(origins, 404, { icon: "gone", title, text }, head);
}

const unavailable = (origins: Origins) =>
  later(origins, {
    icon: "wrench",
    title: "This can’t be opened right now",
    text: "Please try again in a moment.",
  });

function later(origins: Origins, message: Parameters<typeof messagePage>[2]): Response {
  const head = html`<script src="/_keepstuff/later.js"></script>`;
  const response = messagePage(origins, 503, message, head);
  response.headers.set("Retry-After", "30");
  return response;
}

// At the end, because it needs everything above.
await warmUp(answer);
