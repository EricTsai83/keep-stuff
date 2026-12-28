import { mkdir, readdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  createItemId,
  type DraftDetail,
  type FileKind,
  type ItemDetail,
  pathProblem,
  type StoredFile,
  sha256Hex,
  type VersionDetail,
  type Visibility,
} from "@keepstuff/core";
import type { ApiClient } from "../api-client.ts";
import { forEachLimit } from "../concurrency.ts";
import { buildContent, type MetadataFlags, readPublishablePage, submit } from "../content.ts";
import { CliError } from "../errors.ts";
import { localTime, printResult, progress } from "../output.ts";
import { verifyPublished } from "../verify.ts";

const PARALLEL_DOWNLOADS = 8;

type Json = { json: boolean };
type Upload = MetadataFlags & { id?: string; source?: string };
type Target = { id: string; item: ItemDetail | null; expected: number };

/**
 * Without an ID this is a new page and gets a random one, so it cannot end up in another page.
 * With an ID the page must exist, and the caller says which state of it they are replacing.
 */
async function findTarget(
  api: ApiClient,
  id: string | undefined,
  expected: number | undefined,
  flag: string,
): Promise<Target> {
  if (id === undefined) {
    if (expected === undefined) return { id: createItemId(), item: null, expected: 0 };
    throw new CliError("INVALID_INPUT", `${flag} needs --id. Leave out both to make a new page`);
  }
  if (expected === undefined) {
    throw new CliError(
      "INVALID_INPUT",
      `Changing ${id} needs ${flag}. To make a new page, leave out --id`,
    );
  }
  return { id, item: await api.getItem(id), expected };
}

export async function saveCommand(
  api: ApiClient,
  input: string,
  options: Upload & Json & { expectedRevision?: number },
) {
  const page = await readPublishablePage(input, options.source);
  const target = await findTarget(api, options.id, options.expectedRevision, "--expected-revision");
  const { id, item, expected: expectedRevision } = target;
  const existing = item && item.draftRevision > 0 ? await api.getDraft(id) : item;
  const content = buildContent(page, options, existing);
  const baseVersion = item?.latestVersion ?? 0;
  const result = await submit(api, page.files, () =>
    api.saveDraft(id, { expectedRevision, baseVersion, content }),
  );
  const text = `Saved draft ${result.revision} of ${id}. Only you can see it.\n${result.manageUrl}`;
  printResult(options.json, result, text);
}

export async function publishCommand(
  api: ApiClient,
  input: string | undefined,
  options: Upload & Json & { expectedVersion?: number; draft?: boolean },
) {
  if (Boolean(input) === Boolean(options.draft)) {
    throw new CliError("INVALID_INPUT", "Pass either a page to publish or --draft");
  }
  if (options.draft && options.id === undefined) {
    throw new CliError("INVALID_INPUT", "--draft needs the --id of the page it belongs to");
  }
  const target = await findTarget(api, options.id, options.expectedVersion, "--expected-version");
  const { id, item, expected: expectedVersion } = target;
  if (item && item.visibility !== "private") {
    progress(`${id} is shared (${item.visibility}). Readers will see this version immediately.`);
  }

  const prepare = async () => {
    if (!input) {
      const draft = await api.getDraft(id);
      const publish = () => api.publish(id, { expectedVersion, draftRevision: draft.revision });
      return { content: draft, publish };
    }
    const page = await readPublishablePage(input, options.source);
    const existing = item && item.latestVersion > 0 ? item : null;
    const content = buildContent(page, options, existing);
    const publish = () =>
      submit(api, page.files, () => api.publish(id, { expectedVersion, content }));
    return { content, publish };
  };
  const { content, publish } = await prepare();
  const result = await publish();
  await verifyPublished(result, content);

  const headline = `Published ${id} v${result.version} at ${localTime(result.publishedAt)}`;
  const text = result.shareUrl
    ? `${headline}\nShare link:    ${result.shareUrl}\nFixed version: ${result.versionUrl}`
    : `${headline}\nOnly you can see it. Share it here: ${result.manageUrl}`;
  printResult(options.json, result, text);
}

export async function shareCommand(
  api: ApiClient,
  id: string,
  options: Json & { to: Visibility; expectedVersion?: number },
) {
  if (options.to !== "private" && options.expectedVersion === undefined) {
    throw new CliError("INVALID_INPUT", "Pass --expected-version with the version you reviewed");
  }
  const result = await api.share(id, options.to, options.expectedVersion);
  const text = result.shareUrl
    ? `${id} is shared (${result.visibility}): ${result.shareUrl}`
    : `${id} is private. Its links no longer work.`;
  printResult(options.json, result, text);
}

export async function listCommand(
  api: ApiClient,
  options: Json & { query?: string; cursor?: string; limit?: string },
) {
  const { query, cursor, limit } = options;
  const page = await api.listItems({ query, cursor, limit });
  const lines = page.items.map((item) => {
    const version = item.latestVersion > 0 ? `v${item.latestVersion}` : "draft";
    const time = localTime(item.publishedAt ?? item.draftUpdatedAt);
    return [item.id, version, time, item.visibility, item.title].join("\t");
  });
  if (page.nextCursor) lines.push(`More: --cursor "${page.nextCursor}"`);
  printResult(options.json, page, lines.join("\n") || "Nothing found");
}

export async function historyCommand(api: ApiClient, id: string, options: Json) {
  const item = await api.getItem(id);
  const lines = item.versions.map((version) =>
    [
      `v${version.version}`,
      localTime(version.publishedAt),
      version.title,
      version.versionUrl ?? "private",
    ].join("\t"),
  );
  printResult(options.json, item, lines.join("\n") || "Nothing is published yet");
}

export async function getCommand(
  api: ApiClient,
  id: string,
  options: Json & { out: string; draft?: boolean; version?: number; source?: boolean },
) {
  const { out } = options;
  if (options.draft && options.version !== undefined) {
    throw new CliError("INVALID_INPUT", "Pass either --draft or --version");
  }
  if ((await readdir(out).catch(() => [])).length > 0) {
    throw new CliError("OUTPUT_NOT_EMPTY", `${out} is not empty`);
  }
  const item = await api.getItem(id);
  const useDraft = options.draft || (item.latestVersion === 0 && options.version === undefined);
  const content = useDraft
    ? await api.getDraft(id)
    : await api.getVersion(id, options.version ?? item.latestVersion);

  const kind: FileKind = options.source ? "source" : "site";
  const files = content.files.filter((file) => file.kind === kind);
  if (files.length === 0) throw new CliError("NOT_FOUND", `${id} was saved without source files`);
  await downloadFiles(api, content, files, () => out);

  const result = {
    ok: true,
    id,
    title: content.title,
    summary: content.summary,
    tags: content.tags,
    from:
      "revision" in content ? { draftRevision: content.revision } : { version: content.version },
    /** Pass these back when saving or publishing. */
    expectedVersion: item.latestVersion,
    expectedRevision: item.draftRevision,
    out,
    files: files.map((file) => file.path),
  };
  const text = `Wrote ${files.length} files to ${out}\nPublish changes with --expected-version ${item.latestVersion}`;
  printResult(options.json, result, text);
}

/** Downloads files into the folder chosen for their kind, and checks every byte. */
export async function downloadFiles(
  api: ApiClient,
  content: VersionDetail | DraftDetail,
  files: StoredFile[],
  folderFor: (kind: FileKind) => string,
): Promise<void> {
  const from = "version" in content ? content.version : "draft";
  await forEachLimit(files, PARALLEL_DOWNLOADS, async ({ kind, path, sha256 }) => {
    // The server checks paths too, but nothing it sends may write outside the folder.
    const problem = pathProblem(kind, path);
    if (problem) throw new CliError("INTERNAL", `The server sent an unsafe path: ${problem}`);
    const bytes = await api.download(content.itemId, from, kind, path);
    if ((await sha256Hex(bytes)) !== sha256) {
      throw new CliError("INTERNAL", `${path} was damaged during the download`);
    }
    const target = join(folderFor(kind), path);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, bytes);
  });
}
