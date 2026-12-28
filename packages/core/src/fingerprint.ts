import type * as Effect from "effect/Effect";
import type { FileRef, VersionContent } from "./contract.ts";
import { sha256Hex } from "./encoding.ts";

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Identifies the content of a version. Two submissions with the same fingerprint are the same
 * publish, so a retry can return the original result. Times and local paths are not included.
 */
export function fingerprint(content: VersionContent): Effect.Effect<string> {
  const files = content.files
    .map(({ kind, path, sha256 }: FileRef) => [kind, path, sha256] as const)
    .sort((a, b) => compare(a[0], b[0]) || compare(a[1], b[1]));
  return sha256Hex(JSON.stringify(["v1", content.title, content.summary, content.tags, files]));
}
