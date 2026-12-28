import { readFile } from "node:fs/promises";
import { schemas, sha256Hex, type VersionContent } from "@keepstuff/core";
import type { ApiClient } from "./api-client.ts";
import { forEachLimit } from "./concurrency.ts";
import { CliError } from "./errors.ts";
import { type LocalFile, readSite, readSource } from "./local-files.ts";
import { progress } from "./output.ts";
import { checkSite, type Issue, type PageMetadata } from "./validate.ts";

const PARALLEL_UPLOADS = 8;

export type LocalPage = { files: LocalFile[]; issues: Issue[]; metadata: PageMetadata };
export type MetadataFlags = { title?: string; summary?: string; tag?: string[] };
type KnownMetadata = { title: string; summary: string; tags: string[] };

export const hasErrors = (issues: Issue[]) => issues.some((issue) => issue.level === "error");

export async function readPage(input: string, source?: string): Promise<LocalPage> {
  const [site, extra] = await Promise.all([
    readSite(input),
    source ? readSource(source) : { files: [], issues: [] },
  ]);
  const check = await checkSite(site.files);
  return {
    files: [...site.files, ...extra.files],
    issues: [...site.issues, ...extra.issues, ...check.issues],
    metadata: check.metadata,
  };
}

/** Reads a page that is about to be uploaded, and stops if it would not work. */
export async function readPublishablePage(input: string, source?: string): Promise<LocalPage> {
  const page = await readPage(input, source);
  if (hasErrors(page.issues)) {
    throw new CliError("INVALID_INPUT", "The page has problems. Nothing was uploaded", {
      issues: page.issues,
    });
  }
  for (const issue of page.issues) progress(formatIssue(issue));
  return page;
}

export function formatIssue({ level, code, path, message }: Issue): string {
  return `${level} ${code} ${path}: ${message}`;
}

/** Flags win, then what the item already has, then what the HTML says about itself. */
export function buildContent(
  page: LocalPage,
  flags: MetadataFlags,
  existing: KnownMetadata | null,
): VersionContent {
  const title = flags.title ?? existing?.title ?? page.metadata.title;
  if (!title) {
    throw new CliError("INVALID_INPUT", "Add a <title> to the page, or pass --title");
  }
  const { content } = schemas.saveDraft.parse({
    expectedRevision: 0,
    content: {
      title,
      summary: flags.summary ?? existing?.summary ?? page.metadata.description ?? "",
      tags: flags.tag ?? existing?.tags ?? [],
      files: page.files.map(({ kind, path, sha256 }) => ({ kind, path, sha256 })),
    },
  });
  return content;
}

/** Uploads new files, then submits. Uploads again if a file was cleaned up in between. */
export async function submit<Result>(
  api: ApiClient,
  files: LocalFile[],
  send: () => Promise<Result>,
): Promise<Result> {
  await uploadMissing(api, files);
  try {
    return await send();
  } catch (error) {
    if (!(error instanceof CliError && error.code === "MISSING_BLOB")) throw error;
    await uploadMissing(api, files);
    return send();
  }
}

export async function uploadMissing(
  api: ApiClient,
  files: Pick<LocalFile, "sha256" | "absolutePath" | "path">[],
): Promise<void> {
  const byHash = new Map(files.map((file) => [file.sha256, file]));
  const missing = await api.findMissing([...byHash.keys()]);
  if (missing.length > 0) progress(`Uploading ${missing.length} of ${byHash.size} files`);
  await forEachLimit(missing, PARALLEL_UPLOADS, async (hash) => {
    const file = byHash.get(hash);
    if (!file) return;
    const bytes = new Uint8Array(await readFile(file.absolutePath));
    if ((await sha256Hex(bytes)) !== hash) {
      throw new CliError("INVALID_INPUT", `${file.path} changed while it was being uploaded`);
    }
    await api.upload(hash, bytes);
  });
}
