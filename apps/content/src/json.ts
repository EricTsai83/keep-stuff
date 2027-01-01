import {
  type Origins,
  type PublicList,
  publicUrls,
  type SharedPage,
  type SharedVersions,
  sha256Hex,
  thumbnailPath,
  type Visibility,
} from "@keepstuff/core";
import type { findSharedManifest, PublicItem, SharedItem, SharedVersion } from "@keepstuff/store";
import * as Effect from "effect/Effect";
import { matchesEtag } from "./files.ts";

export const jsonResponse = Effect.fnUntraced(function* (
  request: Request,
  document: unknown,
  { visibility = "public" }: { visibility?: Visibility } = {},
) {
  const body = JSON.stringify(document);
  const etag = `"${(yield* sha256Hex(body)).slice(0, 32)}"`;
  const headers = new Headers({
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-cache",
    "X-Content-Type-Options": "nosniff",
    "Access-Control-Allow-Origin": "*",
    ETag: etag,
  });
  if (visibility !== "public") headers.set("X-Robots-Tag", "noindex");
  if (matchesEtag(request.headers.get("If-None-Match"), etag)) {
    return new Response(null, { status: 304, headers });
  }
  return new Response(request.method === "HEAD" ? null : body, { headers });
});

export function indexDocument(origins: Origins, items: readonly PublicItem[]): PublicList {
  return {
    items: items.flatMap((item) => {
      const { id, title, summary, tags, version, publishedAt, thumbnail } = item;
      const urls = publicUrls(origins, item, version);
      if (!urls.shareUrl) return [];
      const picture = thumbnail && { thumbnailUrl: origins.content + thumbnailPath(id, thumbnail) };
      return [{ id, title, summary, tags, version, publishedAt, ...urls, ...picture }];
    }),
  };
}

export function latestDocument(origins: Origins, item: SharedItem): SharedPage | null {
  const { id, visibility, version, title, summary, publishedAt } = item;
  const urls = publicUrls(origins, item, version);
  if (!urls.shareUrl) return null;
  return { id, visibility, version, title, summary, publishedAt, ...urls };
}

export function versionsDocument(
  origins: Origins,
  latest: SharedVersion,
  versions: readonly SharedVersion[],
): SharedVersions {
  return {
    id: latest.id,
    latestVersion: latest.version,
    versions: versions.flatMap((one) => {
      const { version, title, publishedAt } = one;
      const { versionUrl: url } = publicUrls(origins, one, version);
      return url ? [{ version, title, publishedAt, url }] : [];
    }),
  };
}

type Manifest = NonNullable<Effect.Success<ReturnType<typeof findSharedManifest>>>;

export function manifestDocument(origins: Origins, manifest: Manifest) {
  const { id, version, title, summary, tags, publishedAt, fingerprint, files } = manifest;
  const { shareUrl, versionUrl } = publicUrls(origins, manifest, version);
  return {
    schemaVersion: 1,
    id,
    version,
    title,
    summary,
    tags,
    publishedAt,
    fingerprint,
    shareUrl,
    versionUrl,
    files,
  };
}
