import { type Origins, publicUrls, sha256Hex, type Visibility } from "@keepstuff/core";
import type { findSharedManifest, PublicItem, SharedVersion } from "@keepstuff/store";
import { matchesEtag } from "./files.ts";

export async function jsonResponse(
  request: Request,
  document: unknown,
  { visibility = "public" }: { visibility?: Visibility } = {},
): Promise<Response> {
  const body = JSON.stringify(document);
  const etag = `"${(await sha256Hex(body)).slice(0, 32)}"`;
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
}

export function indexDocument(origins: Origins, items: PublicItem[]) {
  return {
    items: items.map((item) => ({
      id: item.publicId,
      title: item.title,
      summary: item.summary,
      tags: item.tags,
      version: item.version,
      publishedAt: item.publishedAt,
      ...publicUrls(origins, item, item.version),
    })),
  };
}

export function versionsDocument(origins: Origins, publicId: string, versions: SharedVersion[]) {
  return {
    id: publicId,
    latestVersion: versions[0]?.version,
    versions: versions.map(({ visibility, version, title, publishedAt }) => ({
      version,
      title,
      publishedAt,
      url: publicUrls(origins, { publicId, visibility }, version).versionUrl,
    })),
  };
}

type Manifest = NonNullable<Awaited<ReturnType<typeof findSharedManifest>>>;

export function manifestDocument(origins: Origins, manifest: Manifest) {
  const { publicId, version, title, summary, tags, publishedAt, fingerprint, files } = manifest;
  const { shareUrl, versionUrl } = publicUrls(origins, manifest, version);
  return {
    schemaVersion: 1,
    id: publicId,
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
