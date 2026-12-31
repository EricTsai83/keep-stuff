import {
  type FileRef,
  InvalidInput,
  MissingBlob,
  type StoredFile,
  siteMediaType,
} from "@keepstuff/core";
import * as Effect from "effect/Effect";
import { all } from "./database.ts";
import { CurrentTerms, type Terms } from "./terms.ts";

/** File lists travel as one JSON parameter because D1 allows 100 bound parameters per query. */
export function filesParameter(files: readonly FileRef[]): string {
  return JSON.stringify(files.map((file) => ({ ...file, mediaType: mediaTypeOf(file) })));
}

export function mediaTypeOf({ kind, path }: FileRef): string {
  return (kind === "site" && siteMediaType(path)) || "application/octet-stream";
}

/** Where the files of the owner are in the bucket. Only the owner's own clean-up deletes there. */
export const BLOBS = "blobs/";
/** Where those are that only guests have. Their clean-up never deletes anything else. */
export const GUEST_BLOBS = "guest-blobs/";
/** SQL that holds for a file which is among those of the owner, whoever else may use it. */
export const isOwners = (key: string) => `${key} GLOB '${BLOBS}*'`;

/**
 * What has to hold for a file `b` so that it can be used, and the value for `parameter`. The owner
 * never uses one that is among those of the guests, but uploads it. Guests can only use what they
 * have uploaded themselves, and learn nothing about what others have.
 */
export const usable = ({ guest }: Terms, parameter: string) =>
  guest === null
    ? { sql: isOwners("b.r2_key"), values: [] }
    : {
        sql: `EXISTS (SELECT 1 FROM guest_files g
                      WHERE g.workspace_id = ${parameter} AND g.sha256 = b.sha256)`,
        values: [guest],
      };

/**
 * Selects the rows of `filesParameter` bound as `parameter`. The hash is NULL for a file that cannot
 * be used any more, which fails NOT NULL and rolls back.
 */
export const fileRows = (parameter: string, { sql }: ReturnType<typeof usable>) => `
  SELECT value ->> 'kind' AS kind, value ->> 'path' AS path,
         (SELECT b.sha256 FROM blobs b WHERE b.sha256 = value ->> 'sha256' AND ${sql}) AS sha256,
         value ->> 'mediaType' AS media_type
  FROM json_each(${parameter})`;

/** Confirms every file was uploaded and the version stays within the size limit. */
export const assertFilesReady = Effect.fn("assertFilesReady")(function* (
  files: readonly FileRef[],
) {
  const terms = yield* CurrentTerms;
  const { filesPerVersion, versionBytes, isTrial } = terms;
  /** Tells those who try KeepStuff that this is about their trial. */
  const about = (limit: string) => isTrial && { details: { limit } };
  if (files.length > filesPerVersion) {
    const message = `A version can hold at most ${filesPerVersion} files`;
    return yield* new InvalidInput({ message, ...about("files") });
  }
  const hashes = [...new Set(files.map((file) => file.sha256))];
  const own = usable(terms, "?2");
  const rows = yield* all<{ sha256: string; size: number }>(
    `SELECT b.sha256, b.size FROM blobs b
     WHERE b.missing_since IS NULL AND b.sha256 IN (SELECT value FROM json_each(?1))
       AND ${own.sql}`,
    JSON.stringify(hashes),
    ...own.values,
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
  if (total > versionBytes) {
    const message = `A version can hold at most ${versionBytes} bytes`;
    return yield* new InvalidInput({ message, ...about("bytes") });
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
