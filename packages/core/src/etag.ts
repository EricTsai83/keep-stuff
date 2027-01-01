/** Whether a browser or a cache that says `If-None-Match` has this already. */
export function matchesEtag(ifNoneMatch: string | null, etag: string): boolean {
  if (!ifNoneMatch) return false;
  if (ifNoneMatch.trim() === "*") return true;
  // Compression at the edge turns a strong ETag into a weak one, so compare without the prefix.
  return ifNoneMatch.split(",").some((value) => value.trim().replace(/^W\//, "") === etag);
}
