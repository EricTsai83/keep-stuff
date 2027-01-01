import {
  httpsLocation,
  MAINTENANCE_HEADER,
  matchesEtag,
  type Origins,
  previewPath,
  sharedFrameAncestors,
  verifyPreviewToken,
  versionPath,
} from "@keepstuff/core";
import {
  findPreviewFile,
  findPublicThumbnail,
  findSharedFile,
  findSharedItem,
  findSharedManifest,
  isDraftReplaced,
  listPublicItems,
  listSharedVersions,
  openThumbnail,
  type PublicFile,
  type Store,
  storeLayer,
} from "@keepstuff/store";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import { type ServeOptions, serveFile } from "./files.ts";
import {
  indexDocument,
  jsonResponse,
  latestDocument,
  manifestDocument,
  versionsDocument,
} from "./json.ts";
import { messagePage } from "./page.ts";
import { parseContentRoute, parseSiteRoute, type SiteRoute, splitCalm } from "./routes.ts";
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
    const closed = later("Closed for maintenance", "Links will work again afterwards.");
    closed.headers.set(MAINTENANCE_HEADER, "true");
    return closed;
  }

  const secure = httpsLocation(request.url, origins.content);
  if (secure) return redirect(secure);
  return Effect.runPromise(
    respond(request, origins, env, context).pipe(
      Effect.map((response) => response ?? notFound()),
      // Never fall back to an answer that skipped the access check.
      Effect.catchCause((cause) => {
        console.error({ event: "request_failed", error: Cause.pretty(cause) });
        return Effect.succeed(unavailable());
      }),
      Effect.provide(storeLayer(env)),
    ),
  );
}

/** What the reader gets, or null when there is nothing they may see. */
type Answer = Effect.Effect<Response | null, unknown, Store>;

/**
 * The website asks here for what it shows to everyone. Splitting by host name keeps author-made files
 * off the host where the owner is signed in. Any other address, plain HTTP included, gets nothing.
 */
function respond(request: Request, origins: Origins, env: Env, context: ExecutionContext): Answer {
  const url = new URL(request.url);
  if (url.origin === origins.site) return handleSite(parseSiteRoute(url), request, origins);
  if (url.origin === origins.content) return handleContent(url, request, origins, env, context);
  return Effect.succeed(null);
}

const handleSite = Effect.fnUntraced(function* (
  route: SiteRoute | null,
  request: Request,
  origins: Origins,
) {
  switch (route?.type) {
    case undefined:
      return null;
    case "index":
      return yield* jsonResponse(request, indexDocument(origins, yield* listPublicItems()));
    case "latest": {
      const item = yield* findSharedItem(route.address);
      const document = item && latestDocument(origins, item);
      if (!document) return null;
      return yield* jsonResponse(request, document, { visibility: document.visibility });
    }
    case "versions": {
      const versions = yield* listSharedVersions(route.address);
      const [latest] = versions;
      const document = latest && versionsDocument(origins, latest, versions);
      if (!document) return null;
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
    case "thumbnail":
      return yield* serveThumbnail(request, route.itemId, route.name);
    case "preview": {
      const time = yield* Clock.currentTimeMillis;
      const { token, path } = route;
      const claims = yield* verifyPreviewToken(token, env.PREVIEW_SIGNING_KEY, time / 1000);
      if (!claims) return expired();
      const show = Effect.gen(function* () {
        const file = yield* findPreviewFile(claims, path, new Date(time).toISOString());
        if (!file) return (yield* isDraftReplaced(claims)) ? replaced() : null;
        return yield* serve(file, {
          baseUrl: origins.content + prefix + previewPath(token),
          frameAncestors: origins.site,
          cacheControl: "no-store",
          noindex: true,
          // Once a guest is gone, nothing of theirs should be left anywhere.
          isCached: !claims.guest,
        });
      });
      return yield* claims.guest ? forGuest(claims.guest, env, show) : show;
    }
  }
});

/**
 * A picture never changes, but whether everyone may see it does. So a browser keeps it, and asks each
 * time.
 */
const serveThumbnail = Effect.fnUntraced(function* (
  request: Request,
  itemId: string,
  name: string,
) {
  const key = yield* findPublicThumbnail(itemId, name);
  if (!key) return null;
  const etag = `"${name}"`;
  const headers = new Headers({
    "Content-Type": "image/webp",
    "Cache-Control": "no-cache",
    "X-Content-Type-Options": "nosniff",
    ETag: etag,
  });
  if (matchesEtag(request.headers.get("If-None-Match"), etag)) {
    return new Response(null, { status: 304, headers });
  }
  const picture = yield* openThumbnail(key);
  if (!picture) return null;
  headers.set("Content-Length", String(picture.size));
  return new Response(picture.body, { headers });
});

/** The address of a preview works for everybody who has it, so how often is limited. */
const forGuest = Effect.fnUntraced(function* (guest: string, { TRIAL_RATE }: Env, show: Answer) {
  if (!TRIAL_RATE) return null;
  const { success } = yield* Effect.promise(() => TRIAL_RATE.limit({ key: guest }));
  return success ? yield* show : unavailable();
});

const redirect = (location: string) =>
  new Response(null, {
    status: 302,
    headers: { Location: location, "Cache-Control": "no-store" },
  });

/** The same answer whether a page never existed, is private, or was withdrawn. */
const notFound = () =>
  messagePage(404, {
    icon: "gone",
    title: "This page isn’t available",
    text: "The link may be incomplete, or the author stopped sharing it. Ask them for the full link.",
  });

/** Only the author gets there, from a page that was open for too long. */
const expired = () =>
  messagePage(404, {
    icon: "gone",
    title: "This preview has expired",
    text: "Open the page again from your library.",
  });

/** The management UI then offers the new one. See `Page` there. */
const replaced = () =>
  messagePage(404, {
    icon: "gone",
    title: "This draft has been replaced",
    text: "Press Update to see the latest.",
    script: "replaced.js",
  });

const unavailable = () => later("This can’t be opened right now", "Please try again in a moment.");

function later(title: string, text: string): Response {
  const response = messagePage(503, { icon: "wrench", title, text });
  response.headers.set("Retry-After", "30");
  return response;
}

// At the end, because it needs everything above.
await warmUp(answer);
