import {
  FILE_KINDS,
  type FileRef,
  findUnwritable,
  InvalidInput,
  LIMITS,
  MissingBlob,
  type StoredFile,
  siteMediaType,
} from "@keepstuff/core";
import * as Effect from "effect/Effect";
import { all } from "./database.ts";

/** File lists travel as one JSON parameter because D1 allows 100 bound parameters per query. */
export function filesParameter(files: readonly FileRef[]): string {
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

/** For new content only. What is there already can still be restored, tagged and imported. */
export const assertWritable = Effect.fn("assertWritable")(function* (files: readonly FileRef[]) {
  for (const kind of FILE_KINDS) {
    const paths = files.filter((file) => file.kind === kind).map((file) => file.path);
    const problem = findUnwritable(paths);
    if (problem) {
      return yield* new InvalidInput({ message: `${problem.path}: ${problem.reason}` });
    }
  }
});

/** Confirms every file was uploaded and the version stays within the size limit. */
export const assertFilesReady = Effect.fn("assertFilesReady")(function* (
  files: readonly FileRef[],
) {
  const hashes = [...new Set(files.map((file) => file.sha256))];
  const rows = yield* all<{ sha256: string; size: number }>(
    `SELECT sha256, size FROM blobs
     WHERE missing_since IS NULL AND sha256 IN (SELECT value FROM json_each(?1))`,
    JSON.stringify(hashes),
  );
  const sizes = new Map(rows.map((row) => [row.sha256, row.size]));
  const missing = hashes.filter((hash) => !sizes.has(hash));
  if (missing.length > 0) {
    return yield* new MissingBlob({
      message: "Some files are not uploaded yet",
      details: { sha256: missing },
    });
  }
  const total = files.reduce((sum, file) => sum + (sizes.get(file.sha256) ?? 0), 0);
  if (total > LIMITS.versionBytes) {
    const message = `A version can hold at most ${LIMITS.versionBytes} bytes`;
    return yield* new InvalidInput({ message });
  }
});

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
