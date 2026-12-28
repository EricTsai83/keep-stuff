import {
  type Origins,
  type PreviewClaims,
  previewPath,
  sharedFrameAncestors,
  verifyPreviewToken,
  versionPath,
} from "@keepstuff/core";
import {
  findPreviewFile,
  findSharedFile,
  findSharedItem,
  findSharedManifest,
  listPublicItems,
  listSharedVersions,
} from "@keepstuff/store";
import { serveFile } from "./files.ts";
import { homePage } from "./home-page.ts";
import { indexDocument, jsonResponse, manifestDocument, versionsDocument } from "./json.ts";
import { errorPage } from "./page.ts";
import { type ContentRoute, parseContentRoute, parseSiteRoute, type SiteRoute } from "./routes.ts";
import { sharePage } from "./share-page.ts";

export default {
  async fetch(request, env): Promise<Response> {
    if (request.method !== "GET" && request.method !== "HEAD") {
      return new Response(null, { status: 405, headers: { Allow: "GET, HEAD" } });
    }
    const origins = { site: env.SITE_ORIGIN, content: env.CONTENT_ORIGIN };
    if (env.MAINTENANCE === "true") return unavailable(origins);

    const url = new URL(request.url);
    try {
      // The management Worker passes on the site's public pages. Splitting by host name keeps
      // author-made files off the host where the owner is signed in.
      const response =
        url.origin === origins.site
          ? await handleSite(parseSiteRoute(url), request, origins, env)
          : await handleContent(parseContentRoute(url), request, url.origin, origins, env);
      return response ?? notFound(origins);
    } catch (error) {
      // Never fall back to an answer that skipped the access check.
      console.error({ event: "request_failed", error: String(error) });
      return unavailable(origins);
    }
  },
} satisfies ExportedHandler<Env>;

/** Returns null when there is nothing the reader may see. */
async function handleSite(
  route: SiteRoute | null,
  request: Request,
  origins: Origins,
  env: Env,
): Promise<Response | null> {
  switch (route?.type) {
    case undefined:
      return null;
    case "redirect":
      return redirect(route.location);
    case "home":
      return homePage(origins, await listPublicItems(env.DB));
    case "index":
      return jsonResponse(request, indexDocument(origins, await listPublicItems(env.DB)));
    case "share": {
      const item = await findSharedItem(env.DB, route.publicId);
      return item && sharePage(origins, item);
    }
    case "versions": {
      const versions = await listSharedVersions(env.DB, route.publicId);
      const [latest] = versions;
      if (!latest) return null;
      const document = versionsDocument(origins, route.publicId, versions);
      return jsonResponse(request, document, { visibility: latest.visibility });
    }
  }
}

/** Returns null when there is nothing the reader may see. */
async function handleContent(
  route: ContentRoute | null,
  request: Request,
  origin: string,
  origins: Origins,
  env: Env,
): Promise<Response | null> {
  switch (route?.type) {
    case undefined:
      return null;
    case "redirect":
      return redirect(route.location);
    case "manifest": {
      const manifest = await findSharedManifest(env.DB, route.publicId, route.version);
      if (!manifest) return null;
      const document = manifestDocument(origins, manifest);
      return jsonResponse(request, document, { visibility: manifest.visibility });
    }
    case "file": {
      const file = await findSharedFile(env.DB, route.publicId, route.version, route.path);
      if (!file) return null;
      return serveFile(request, env.BUCKET, file, {
        baseUrl: origin + versionPath(route.publicId, route.version),
        frameAncestors: sharedFrameAncestors(origins.site),
        cacheControl: "no-cache",
        noindex: file.visibility !== "public",
      });
    }
    case "preview": {
      const claims = await readPreviewToken(route.token, env);
      const file = claims && (await findPreviewFile(env.DB, claims, route.path));
      if (!file) return null;
      return serveFile(request, env.BUCKET, file, {
        baseUrl: origin + previewPath(route.token),
        frameAncestors: origins.site,
        cacheControl: "no-store",
        noindex: true,
      });
    }
  }
}

const redirect = (location: string) =>
  new Response(null, {
    status: 302,
    headers: { Location: location, "Cache-Control": "no-store" },
  });

function readPreviewToken(token: string, env: Env): Promise<PreviewClaims | null> {
  return verifyPreviewToken(token, env.PREVIEW_SIGNING_KEY, Date.now() / 1000);
}

/** The same answer whether a page never existed, is private, or was withdrawn. */
function notFound(origins: Origins): Response {
  return errorPage(origins, 404, "找不到這個頁面", "連結可能有誤，或作者已停止分享。");
}

function unavailable(origins: Origins): Response {
  const response = errorPage(origins, 503, "暫時無法開啟", "服務正在恢復，請稍後再試。");
  response.headers.set("Retry-After", "30");
  return response;
}
