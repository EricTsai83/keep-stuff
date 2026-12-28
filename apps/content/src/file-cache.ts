import type { PublicFile } from "@keepstuff/store";
import type { Range } from "./files.ts";

/**
 * Keeps the bytes of small files near their readers, so that only the access check travels to the
 * database. Withdrawing a page still works at once: every request asks D1 first, and an entry
 * says nothing about who may see it. It is reachable from this code only.
 */
const CACHE_NAME = "keepstuff-files";
/** Bounded because the copy for the cache waits in memory while a slow reader catches up. */
const LARGEST_CACHED_BYTES = 1_000_000;
/** Limits how long the bytes of an erased page can linger. */
const LIFETIME_SECONDS = 24 * 60 * 60;

/** A file's name is the hash of its content, so an entry can never be outdated. */
const cacheKey = ({ sha256 }: PublicFile) => `https://files.keepstuff.invalid/${sha256}`;

export async function openFile(
  bucket: R2Bucket,
  context: ExecutionContext,
  file: PublicFile,
  range: Range | null,
): Promise<ReadableStream | null> {
  const isCacheable = !range && file.size > 0 && file.size <= LARGEST_CACHED_BYTES;
  const cache = isCacheable ? await openCache() : null;
  const cached = await cache?.match(cacheKey(file)).catch(() => undefined);
  if (cached?.body) return cached.body;

  const object = await bucket.get(file.r2Key, range ? { range } : undefined);
  if (!object) throw new Error(`File ${file.sha256} is missing from storage`);
  if (!cache) return object.body;

  const [body, copy] = object.body.tee();
  const entry = new Response(copy, {
    headers: {
      "Cache-Control": `public, max-age=${LIFETIME_SECONDS}`,
      "Content-Length": String(file.size),
    },
  });
  const store = cache.put(cacheKey(file), entry).catch((error) => {
    console.warn({ event: "cache_write_failed", error: String(error) });
  });
  context.waitUntil(store);
  return body;
}

/** The cache only saves time. Without it, files come from R2. */
const openCache = () => caches.open(CACHE_NAME).catch(() => null);
