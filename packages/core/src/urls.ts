import type { Visibility } from "./access.ts";

/**
 * An installation has two host names. The site holds the management UI and the share pages. The
 * content host serves author-made pages and nothing else, so their code never runs on the site.
 */
export type Origins = { site: string; content: string };

/** Marks answers of an installation in maintenance mode, as opposed to one with an outage. */
export const MAINTENANCE_HEADER = "X-KeepStuff-Maintenance";

export type PublicUrls = { shareUrl: string; versionUrl: string; manifestUrl: string };

/** What decides an item's public URLs: which item it is, and what a reader needs to open it. */
export type SharedAddress = { id: string; shareKey: string | null; visibility: Visibility };

/** The query parameter of a share link that holds the key. */
export const SHARE_KEY_PARAMETER = "sk";

export const sharePath = ({ id, shareKey, visibility }: SharedAddress) =>
  visibility === "public" ? `/a/${id}` : `/a/${id}?${SHARE_KEY_PARAMETER}=${shareKey}`;
/**
 * `name` is the ID of a public item, or the key of one shared by link. The key is part of the
 * path here because the browser drops the query when a page loads "./main.js".
 */
export const versionPath = (name: string, version: number) => `/a/${name}/v/${version}/`;
/** The owner's page for an item. It needs a sign-in, so it lives apart from the share links. */
export const managePath = (id: string) => `/artifact/${id}`;
/**
 * Where to send a request that arrived over plain HTTP at an address that uses HTTPS, or null. A
 * custom domain answers both, and only the HTTPS one counts as the site or the content host.
 */
export function httpsLocation(requestUrl: string, origin: string): string | null {
  const url = new URL(requestUrl);
  const expected = new URL(origin);
  if (url.protocol !== "http:" || expected.protocol !== "https:") return null;
  if (url.hostname !== expected.hostname) return null;
  return expected.origin + url.pathname + url.search;
}

export const previewPath = (token: string) => `/p/${token}/`;

/** The picture of an item in the public list, on the content host. */
export const thumbnailPath = (id: string, name: string) => `/t/${id}/${name}`;
/** The same for whoever the item belongs to, on the site. */
export const ownThumbnailPath = (id: string, name: string) =>
  `/admin/api/items/${id}/thumbnails/${name}`;

/** The list of versions behind a share link. */
export function versionsUrl(shareUrl: string): string {
  const url = new URL(shareUrl);
  url.pathname += "/versions.json";
  return url.href;
}

/** Public links exist only while a page is shared. */
export function publicUrls(
  origins: Origins,
  item: SharedAddress,
  version: number,
): PublicUrls | { shareUrl: null; versionUrl: null; manifestUrl: null } {
  const { id, shareKey, visibility } = item;
  if (visibility === "private" || shareKey === null) {
    return { shareUrl: null, versionUrl: null, manifestUrl: null };
  }
  const versionUrl =
    origins.content + versionPath(visibility === "public" ? id : shareKey, version);
  return {
    shareUrl: origins.site + sharePath(item),
    versionUrl,
    manifestUrl: `${versionUrl}manifest.json`,
  };
}
