import { workHeaders } from "@keepstuff/core";
import type { PublicFile } from "@keepstuff/store";

type ServeOptions = {
  baseUrl: string;
  frameAncestors?: string;
  cacheControl: string;
  noindex: boolean;
};

/** Streams a file from R2. The caller has already checked that the reader may see it. */
export async function serveFile(
  request: Request,
  bucket: R2Bucket,
  file: PublicFile,
  { baseUrl, frameAncestors, cacheControl, noindex }: ServeOptions,
): Promise<Response> {
  const etag = `"${file.sha256}"`;
  const headers = workHeaders(file.mediaType, { baseUrl, frameAncestors });
  headers.set("ETag", etag);
  headers.set("Cache-Control", cacheControl);
  headers.set("Accept-Ranges", "bytes");
  if (noindex) headers.set("X-Robots-Tag", "noindex");

  if (matchesEtag(request.headers.get("If-None-Match"), etag)) {
    return new Response(null, { status: 304, headers });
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
  const object = await bucket.get(file.r2Key, range ? { range } : undefined);
  if (!object) throw new Error(`File ${file.sha256} is missing from storage`);
  if (range) {
    const last = range.offset + range.length - 1;
    headers.set("Content-Range", `bytes ${range.offset}-${last}/${file.size}`);
  }
  headers.set("Content-Length", String(range ? range.length : file.size));
  return new Response(object.body, { status: range ? 206 : 200, headers });
}

export function matchesEtag(ifNoneMatch: string | null, etag: string): boolean {
  if (!ifNoneMatch) return false;
  if (ifNoneMatch.trim() === "*") return true;
  // Compression at the edge turns a strong ETag into a weak one, so compare without the prefix.
  return ifNoneMatch.split(",").some((value) => value.trim().replace(/^W\//, "") === etag);
}

type Range = { offset: number; length: number };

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
