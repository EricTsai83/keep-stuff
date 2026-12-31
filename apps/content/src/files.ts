import { workHeaders } from "@keepstuff/core";
import type { PublicFile } from "@keepstuff/store";
import * as Effect from "effect/Effect";
import { CALM_TAG, type Calm, calm as calmed } from "./calm.ts";
import { openFile } from "./file-cache.ts";

export type ServeOptions = {
  baseUrl: string;
  frameAncestors?: string;
  cacheControl: string;
  noindex: boolean;
  calm: Calm | null;
  /** Whether a copy may stay near the reader. */
  isCached?: boolean;
};

/** Streams a file. The caller has already checked in D1 that the reader may see it. */
export const serveFile = Effect.fnUntraced(function* (
  request: Request,
  context: ExecutionContext,
  file: PublicFile,
  { baseUrl, frameAncestors, cacheControl, noindex, calm, isCached = true }: ServeOptions,
) {
  const isPage = file.mediaType.startsWith("text/html");
  // Not what a page fetches to put it together itself.
  const mode = isPage && isShownAsPage(request) ? calm : null;
  const etag = mode ? `"${file.sha256}-${CALM_TAG}-${mode}"` : `"${file.sha256}"`;
  const headers = workHeaders(file.mediaType, { baseUrl, frameAncestors });
  headers.set("ETag", etag);
  headers.set("Cache-Control", cacheControl);
  if (calm && isPage) headers.set("Vary", "Sec-Fetch-Dest, Accept");
  if (!mode) headers.set("Accept-Ranges", "bytes");
  if (noindex) headers.set("X-Robots-Tag", "noindex");

  if (matchesEtag(request.headers.get("If-None-Match"), etag)) {
    return new Response(null, { status: 304, headers });
  }
  if (mode) {
    if (request.method === "HEAD") return new Response(null, { headers });
    return new Response(calmed(yield* openFile(context, file, null, isCached), mode), { headers });
  }
  if (request.method === "HEAD") {
    headers.set("Content-Length", String(file.size));
    return new Response(null, { headers });
  }

  const range = parseRange(request.headers, etag, file.size);
  if (range === "unsatisfiable") {
    headers.set("Content-Range", `bytes */${file.size}`);
    return new Response(null, { status: 416, headers });
  }
  const body = yield* openFile(context, file, range, isCached);
  if (range) {
    const last = range.offset + range.length - 1;
    headers.set("Content-Range", `bytes ${range.offset}-${last}/${file.size}`);
  }
  headers.set("Content-Length", String(range ? range.length : file.size));
  return new Response(body, { status: range ? 206 : 200, headers });
});

/** Older browsers do not say what a file is for, but ask for HTML by name when they show it. */
function isShownAsPage({ headers }: Request): boolean {
  const use = headers.get("Sec-Fetch-Dest");
  if (use === null) return headers.get("Accept")?.includes("text/html") ?? false;
  return ["document", "iframe", "frame", "embed", "object"].includes(use);
}

export function matchesEtag(ifNoneMatch: string | null, etag: string): boolean {
  if (!ifNoneMatch) return false;
  if (ifNoneMatch.trim() === "*") return true;
  // Compression at the edge turns a strong ETag into a weak one, so compare without the prefix.
  return ifNoneMatch.split(",").some((value) => value.trim().replace(/^W\//, "") === etag);
}

export type Range = { offset: number; length: number };

/** Supports the single ranges media players send. Anything else gets the whole file. */
export function parseRange(
  headers: Headers,
  etag: string,
  size: number,
): Range | "unsatisfiable" | null {
  const ifRange = headers.get("If-Range");
  if (ifRange && ifRange !== etag) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(headers.get("Range") ?? "");
  const [, first = "", last = ""] = match ?? [];
  if (first === "" && last === "") return null;

  if (first === "") {
    const length = Math.min(Number(last), size);
    return length === 0 ? "unsatisfiable" : { offset: size - length, length };
  }
  const offset = Number(first);
  if (offset >= size) return "unsatisfiable";
  const end = last === "" ? size - 1 : Math.min(Number(last), size - 1);
  return end < offset ? null : { offset, length: end - offset + 1 };
}
