import type { Visibility } from "./access.ts";

/**
 * An installation has two host names. The site holds the management UI and the share pages. The
 * content host serves author-made pages and nothing else, so their code never runs on the site.
 */
export type Origins = { site: string; content: string };

export type PublicUrls = { shareUrl: string; versionUrl: string; manifestUrl: string };

export const sharePath = (publicId: string) => `/a/${publicId}/`;
export const versionPath = (publicId: string, version: number) => `/a/${publicId}/v/${version}/`;
export const previewPath = (token: string) => `/p/${token}/`;

/** Public links exist only while a page is shared. */
export function publicUrls(
  origins: Origins,
  item: { publicId: string | null; visibility: Visibility },
  version: number,
): PublicUrls | { shareUrl: null; versionUrl: null; manifestUrl: null } {
  if (item.visibility === "private" || item.publicId === null) {
    return { shareUrl: null, versionUrl: null, manifestUrl: null };
  }
  const versionUrl = origins.content + versionPath(item.publicId, version);
  return {
    shareUrl: origins.site + sharePath(item.publicId),
    versionUrl,
    manifestUrl: `${versionUrl}manifest.json`,
  };
}
