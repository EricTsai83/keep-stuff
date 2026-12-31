import { inBucket, type PublicFile, StoreFault } from "@keepstuff/store";
import * as Effect from "effect/Effect";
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

export const openFile = Effect.fnUntraced(function* (
  context: ExecutionContext,
  file: PublicFile,
  range: Range | null,
  isCached = true,
) {
  const isCacheable = isCached && !range && file.size > 0 && file.size <= LARGEST_CACHED_BYTES;
  const cache = isCacheable ? yield* openCache : null;
  const cached = cache && (yield* orNull(() => cache.match(cacheKey(file))));
  if (cached?.body) return cached.body;

  const object = yield* inBucket((bucket) => bucket.get(file.r2Key, range ? { range } : undefined));
  if (!object) {
    return yield* new StoreFault({ message: `File ${file.sha256} is missing from storage` });
  }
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
});

/** The cache only saves time. Without it, files come from R2. */
const orNull = <A>(operation: () => Promise<A>) =>
  Effect.orElseSucceed(Effect.tryPromise(operation), () => null);
const openCache = orNull(() => caches.open(CACHE_NAME));
