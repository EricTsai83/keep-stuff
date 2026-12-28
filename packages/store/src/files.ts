import { AppError, type FileRef, LIMITS, type StoredFile, siteMediaType } from "@keepstuff/core";
import type { Store } from "./store.ts";

/** File lists travel as one JSON parameter because D1 allows 100 bound parameters per query. */
export function filesParameter(files: FileRef[]): string {
  return JSON.stringify(files.map((file) => ({ ...file, mediaType: mediaTypeOf(file) })));
}

export function mediaTypeOf({ kind, path }: FileRef): string {
  return (kind === "site" && siteMediaType(path)) || "application/octet-stream";
}

/** Selects the rows of `filesParameter` bound as `parameter`. */
export const fileRows = (parameter: string) => `
  SELECT value ->> 'kind' AS kind, value ->> 'path' AS path, value ->> 'sha256' AS sha256,
         value ->> 'mediaType' AS media_type
  FROM json_each(${parameter})`;

/** Confirms every file was uploaded and the version stays within the size limit. */
export async function assertFilesReady({ db }: Store, files: FileRef[]): Promise<void> {
  const hashes = [...new Set(files.map((file) => file.sha256))];
  const { results } = await db
    .prepare(
      `SELECT sha256, size FROM blobs
       WHERE missing_since IS NULL AND sha256 IN (SELECT value FROM json_each(?1))`,
    )
    .bind(JSON.stringify(hashes))
    .all<{ sha256: string; size: number }>();

  const sizes = new Map(results.map((row) => [row.sha256, row.size]));
  const missing = hashes.filter((hash) => !sizes.has(hash));
  if (missing.length > 0) {
    throw new AppError("MISSING_BLOB", "Some files are not uploaded yet", { sha256: missing });
  }
  const total = files.reduce((sum, file) => sum + (sizes.get(file.sha256) ?? 0), 0);
  if (total > LIMITS.versionBytes) {
    throw new AppError("INVALID_INPUT", `A version can hold at most ${LIMITS.versionBytes} bytes`);
  }
}

export type FileRow = {
  kind: StoredFile["kind"];
  path: string;
  sha256: string;
  size: number;
  media_type: string;
};

export function toStoredFile(row: FileRow): StoredFile {
  const { kind, path, sha256, size, media_type } = row;
  return { kind, path, sha256, size, mediaType: media_type };
}
