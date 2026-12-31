import { sha256Hex, VersionContent } from "@keepstuff/core";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";
import { ApiClient } from "./api-client.ts";
import { CliError, hasCode, invalidInput } from "./errors.ts";
import {
  type LocalFile,
  type LocalFiles,
  readSite,
  readSource,
  totalIssues,
} from "./local-files.ts";
import { inLine, progress } from "./output.ts";
import { checkSite, type Issue, type PageMetadata } from "./validate.ts";

const PARALLEL_UPLOADS = 8;

export type LocalPage = {
  readonly files: readonly LocalFile[];
  readonly issues: readonly Issue[];
  readonly metadata: PageMetadata;
};
export type MetadataFlags = {
  readonly title?: string | undefined;
  readonly summary?: string | undefined;
  readonly tag?: readonly string[] | undefined;
};
type KnownMetadata = Pick<VersionContent, "title" | "summary" | "tags">;

export const hasErrors = (issues: readonly Issue[]) =>
  issues.some((issue) => issue.level === "error");

export const readPage = Effect.fn("readPage")(function* (input: string, source?: string) {
  const nothing: LocalFiles = { files: [], issues: [] };
  const [site, extra] = yield* Effect.all(
    [readSite(input), source ? readSource(source) : Effect.succeed(nothing)],
    { concurrency: "unbounded" },
  );
  const check = yield* checkSite(site.files);
  const files = [...site.files, ...extra.files];
  // One that is too large by itself has no files here, and was reported already.
  const total = extra.files.length > 0 && site.files.length > 0 ? totalIssues(files) : [];
  const page: LocalPage = {
    files,
    issues: [...site.issues, ...extra.issues, ...total, ...check.issues],
    metadata: check.metadata,
  };
  return page;
});

/** Reads a page that is about to be uploaded, and stops if it would not work. */
export const readPublishablePage = Effect.fn("readPublishablePage")(function* (
  input: string,
  source?: string,
) {
  const page = yield* readPage(input, source);
  for (const issue of page.issues) yield* progress(formatIssue(issue));
  if (hasErrors(page.issues)) {
    return yield* new CliError({
      code: "INVALID_INPUT",
      message: "The page has problems. Nothing was uploaded",
      details: { issues: page.issues },
    });
  }
  return page;
});

export function formatIssue({ level, code, path, message }: Issue): string {
  return `${level} ${code} ${inLine(path)}: ${inLine(message)}`;
}

/** Flags win, then what the item already has, then what the HTML says about itself. */
export const buildContent = Effect.fn("buildContent")(function* (
  page: LocalPage,
  flags: MetadataFlags,
  existing: KnownMetadata | null,
) {
  const title = flags.title ?? existing?.title ?? page.metadata.title;
  if (!title) return yield* invalidInput("Add a <title> to the page, or pass --title");
  const content = {
    title,
    summary: flags.summary ?? existing?.summary ?? page.metadata.description ?? "",
    tags: flags.tag ?? existing?.tags ?? [],
    files: page.files.map(({ kind, path, sha256 }) => ({ kind, path, sha256 })),
  };
  return yield* Schema.decodeEffect(VersionContent, { errors: "all" })(content).pipe(
    Effect.mapError((error) => invalidInput(error.message)),
  );
});

/** Uploads new files, then submits. Uploads again if a file was cleaned up in between. */
export const submit = <Result, E, R>(
  files: readonly LocalFile[],
  send: Effect.Effect<Result, E, R>,
) =>
  Effect.andThen(uploadMissing(files), send).pipe(
    Effect.catchIf(
      (error) => hasCode(error, "MISSING_BLOB"),
      () => Effect.andThen(uploadMissing(files), send),
    ),
  );

export const uploadMissing = Effect.fn("uploadMissing")(function* (
  files: readonly Pick<LocalFile, "sha256" | "absolutePath" | "path">[],
) {
  const api = yield* ApiClient;
  const fs = yield* FileSystem.FileSystem;
  const byHash = Map.groupBy(files, (file) => file.sha256);
  const missing = yield* api.findMissing([...byHash.keys()]);
  if (missing.length > 0) {
    yield* progress(`Uploading ${missing.length} of ${byHash.size} files`);
  }
  const read = Effect.fnUntraced(function* ({
    absolutePath,
    path,
    sha256,
  }: (typeof files)[number]) {
    const bytes = yield* fs.readFile(absolutePath);
    if ((yield* sha256Hex(bytes)) === sha256) return bytes;
    return yield* invalidInput(`${path} changed while it was being uploaded`);
  });
  const upload = Effect.fnUntraced(function* (hash: string) {
    // In a damaged backup, only one of several files with the same content may be left.
    const [file, ...others] = byHash.get(hash) ?? [];
    if (!file) return;
    const bytes = yield* others.reduce(
      (found, other) => Effect.catch(found, () => read(other)),
      read(file),
    );
    yield* api.upload(hash, bytes);
  });
  yield* Effect.forEach(missing, upload, { concurrency: PARALLEL_UPLOADS, discard: true });
});
