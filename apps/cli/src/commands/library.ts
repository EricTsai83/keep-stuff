import { dirname, join, resolve } from "node:path";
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
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { ApiClient } from "../api-client.ts";
import { buildContent, type MetadataFlags, readPublishablePage, submit } from "../content.ts";
import { checkFolderName, orNull } from "../disk.ts";
import { CliError, internal, invalidInput } from "../errors.ts";
import { inLine, localTime, printResult, progress } from "../output.ts";
import { verifyPublished } from "../verify.ts";

const PARALLEL_DOWNLOADS = 8;

type Json = { json: boolean };
type Upload = MetadataFlags & { id?: string | undefined; source?: string | undefined };
type Target = { id: string; item: ItemDetail | null; expected: number };

/**
 * Without an ID this is a new page and gets a random one, so it cannot end up in another page.
 * With an ID the page must exist, and the caller says which state of it they are replacing.
 */
const findTarget = Effect.fn("findTarget")(function* (
  id: string | undefined,
  expected: number | undefined,
  flag: string,
) {
  if (id === undefined) {
    if (expected === undefined) {
      return { id: createItemId(), item: null, expected: 0 } satisfies Target as Target;
    }
    return yield* invalidInput(`${flag} needs --id. Leave out both to make a new page`);
  }
  if (expected === undefined) {
    return yield* invalidInput(`Changing ${id} needs ${flag}. To make a new page, leave out --id`);
  }
  const api = yield* ApiClient;
  const target: Target = { id, item: yield* api.getItem(id), expected };
  return target;
});

export const saveCommand = Effect.fn("save")(function* (
  input: string,
  options: Upload & Json & { expectedRevision?: number | undefined },
) {
  const api = yield* ApiClient;
  const page = yield* readPublishablePage(input, options.source);
  const target = yield* findTarget(options.id, options.expectedRevision, "--expected-revision");
  const { id, item, expected: expectedRevision } = target;
  const draft = item && item.draftRevision > 0 ? yield* api.getDraft(id) : null;
  const content = yield* buildContent(page, options, draft ?? item);
  const baseVersion = item?.latestVersion ?? 0;
  // Tags that were chosen for the draft before still count, until it is published.
  const isChosen = item?.hasUnpublishedChanges && draft?.changesTags !== false;
  const changesTags = options.tag !== undefined || (draft !== null && isChosen === true);
  const save = api.saveDraft(id, { expectedRevision, baseVersion, content, changesTags });
  const result = yield* submit(page.files, save);
  const text = `Saved draft ${result.revision} of ${id}. Only you can see it.\n${result.manageUrl}`;
  yield* printResult(options.json, result, text);
});

export const publishCommand = Effect.fn("publish")(function* (
  input: string | undefined,
  options: Upload & Json & { expectedVersion?: number | undefined; draft?: boolean },
) {
  const api = yield* ApiClient;
  if (Boolean(input) === Boolean(options.draft)) {
    return yield* invalidInput("Pass either a page to publish or --draft");
  }
  if (options.draft && options.id === undefined) {
    return yield* invalidInput("--draft needs the --id of the page it belongs to");
  }
  const target = yield* findTarget(options.id, options.expectedVersion, "--expected-version");
  const { id, item, expected: expectedVersion } = target;
  if (item && item.visibility !== "private") {
    yield* progress(
      `${id} is shared (${item.visibility}). Readers will see this version immediately.`,
    );
  }

  const publishDraft = Effect.gen(function* () {
    const { revision, files } = yield* api.getDraft(id);
    const result = yield* api.publish(id, { expectedVersion, draftRevision: revision });
    return { result, files };
  });
  const publishPage = Effect.fnUntraced(function* (path: string) {
    const page = yield* readPublishablePage(path, options.source);
    const existing = item && item.latestVersion > 0 ? item : null;
    const content = yield* buildContent(page, options, existing);
    const changesTags = options.tag !== undefined;
    const publish = api.publish(id, { expectedVersion, content, changesTags });
    const result = yield* submit(page.files, publish);
    return { result, files: content.files };
  });
  const { result, files } = yield* input ? publishPage(input) : publishDraft;
  yield* verifyPublished(result, files);

  const headline = `Published ${id} v${result.version} at ${localTime(result.publishedAt)}`;
  const text = result.shareUrl
    ? `${headline}\nShare link:    ${result.shareUrl}\nFixed version: ${result.versionUrl}`
    : `${headline}\nOnly you can see it. Share it here: ${result.manageUrl}`;
  yield* printResult(options.json, result, text);
});

export const shareCommand = Effect.fn("share")(function* (
  id: string,
  options: Json & { to: Visibility; expectedVersion?: number | undefined },
) {
  const api = yield* ApiClient;
  if (options.to !== "private" && options.expectedVersion === undefined) {
    return yield* invalidInput("Pass --expected-version with the version you reviewed");
  }
  const result = yield* api.share(id, options.to, options.expectedVersion);
  const text = result.shareUrl
    ? `${id} is shared (${result.visibility}): ${result.shareUrl}`
    : `${id} is private. Its links no longer work.`;
  yield* printResult(options.json, result, text);
});

export const listCommand = Effect.fn("list")(function* (
  options: Json & {
    query?: string | undefined;
    cursor?: string | undefined;
    limit?: number | undefined;
  },
) {
  const api = yield* ApiClient;
  const page = yield* api.listItems(options);
  const lines = page.items.map((item) => {
    const version = item.latestVersion > 0 ? `v${item.latestVersion}` : "draft";
    const time = localTime(item.publishedAt ?? item.draftUpdatedAt);
    return [item.id, version, time, item.visibility, item.title].map(inLine).join("\t");
  });
  if (page.nextCursor) lines.push(`More: --cursor "${page.nextCursor}"`);
  yield* printResult(options.json, page, lines.join("\n") || "Nothing found");
});

export const historyCommand = Effect.fn("history")(function* (id: string, options: Json) {
  const api = yield* ApiClient;
  const item = yield* api.getItem(id);
  const lines = item.versions.map((version) =>
    [
      `v${version.version}`,
      localTime(version.publishedAt),
      version.title,
      version.versionUrl ?? "private",
    ]
      .map(inLine)
      .join("\t"),
  );
  yield* printResult(options.json, item, lines.join("\n") || "Nothing is published yet");
});

export const getCommand = Effect.fn("get")(function* (
  id: string,
  options: Json & {
    out: string;
    draft?: boolean;
    version?: number | undefined;
    source?: boolean;
  },
) {
  const api = yield* ApiClient;
  const fs = yield* FileSystem.FileSystem;
  const { out } = options;
  const folder = resolve(out); // Looking and writing have to mean the same one.
  if (options.draft && options.version !== undefined) {
    return yield* invalidInput("Pass either --draft or --version");
  }
  yield* checkFolderName(out);
  const present = yield* orNull(fs.readDirectory(folder));
  if (present && present.length > 0) {
    return yield* new CliError({ code: "OUTPUT_NOT_EMPTY", message: `${out} is not empty` });
  }
  const item = yield* api.getItem(id);
  const useDraft = options.draft || (item.latestVersion === 0 && options.version === undefined);
  const content = useDraft
    ? yield* api.getDraft(id)
    : yield* api.getVersion(id, options.version ?? item.latestVersion);

  // The owner may have changed the tags since. Those are what the next version starts from.
  const isStale =
    "version" in content
      ? content.version === item.latestVersion
      : content.changesTags === false && item.latestVersion > 0;
  const tags = isStale ? item.tags : content.tags;

  const kind: FileKind = options.source ? "source" : "site";
  const files = content.files.filter((file) => file.kind === kind);
  if (files.length === 0) {
    const message = `${id} was saved without source files`;
    return yield* new CliError({ code: "NOT_FOUND", message });
  }
  yield* downloadFiles(content, files, () => folder);

  const result = {
    ok: true,
    id,
    title: content.title,
    summary: content.summary,
    tags,
    from:
      "revision" in content ? { draftRevision: content.revision } : { version: content.version },
    /** Pass these back when saving or publishing. */
    expectedVersion: item.latestVersion,
    expectedRevision: item.draftRevision,
    out,
    files: files.map((file) => file.path),
  };
  const text = `Wrote ${files.length} files to ${out}\nPublish changes with --expected-version ${item.latestVersion}`;
  yield* printResult(options.json, result, text);
});

/**
 * Downloads files into the folder chosen for their kind, and checks every byte. Before each write,
 * `confirm` can still stop it.
 */
export const downloadFiles = Effect.fn("downloadFiles")(function* (
  content: VersionDetail | DraftDetail,
  files: readonly StoredFile[],
  folderFor: (kind: FileKind) => string,
  confirm: Effect.Effect<void, CliError> = Effect.void,
) {
  const api = yield* ApiClient;
  const fs = yield* FileSystem.FileSystem;
  const from = "version" in content ? content.version : "draft";
  const download = Effect.fnUntraced(function* ({ kind, path, sha256 }: StoredFile) {
    // The server checks paths too, but nothing it sends may write outside the folder.
    const problem = pathProblem(kind, path);
    if (problem) return yield* internal(`The server sent an unsafe path: ${problem}`);
    const bytes = yield* api.download(content.itemId, from, kind, path);
    if ((yield* sha256Hex(bytes)) !== sha256) {
      return yield* internal(`${path} was damaged during the download`);
    }
    const target = join(folderFor(kind), path);
    yield* confirm;
    // Never replaces a file, so nothing of the user's gets lost whatever the folder holds.
    // Once a write has begun, others that failed wait for it, so it cannot disturb a retry.
    yield* fs
      .makeDirectory(dirname(target), { recursive: true })
      .pipe(Effect.andThen(fs.writeFile(target, bytes, { flag: "wx" })), Effect.uninterruptible);
  });
  yield* Effect.forEach(files, download, { concurrency: PARALLEL_DOWNLOADS, discard: true });
});
