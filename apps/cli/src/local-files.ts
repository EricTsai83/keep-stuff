import { basename, join } from "node:path";
import {
  ENTRY_FILE,
  type FileKind,
  type FileRef,
  findPathCollision,
  findUnwritable,
  LIMITS,
  pathProblem,
  sha256Hex,
  siteMediaType,
} from "@keepstuff/core";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import type { PlatformError } from "effect/PlatformError";
import type { Issue } from "./validate.ts";

export type LocalFile = FileRef & { absolutePath: string; size: number };
export type LocalFiles = { files: LocalFile[]; issues: Issue[] };
type FoundFile = Omit<LocalFile, "sha256">;
type FoundFiles = { files: FoundFile[]; issues: Issue[] };

/** Files the operating system scatters around. Nobody means to publish them. */
const SYSTEM_FILES = new Set([".DS_Store", "Thumbs.db", "desktop.ini"]);

/** Reads a page: one HTML file, or a folder with an index.html. */
export const readSite = (input: string) => Effect.flatMap(findSite(input), hashFiles);

/** Lists what `readSite` would read, without opening the files. */
export const findSite = Effect.fn("findSite")(function* (input: string) {
  const found = yield* inspect(input);
  if (found?.type === "File") {
    if (!/\.html?$/i.test(input)) {
      const issues = [error("INVALID_INPUT", basename(input), "is not an HTML file")];
      return { files: [], issues } satisfies FoundFiles;
    }
    const { absolutePath, size } = found;
    const file = { kind: "site" as const, path: ENTRY_FILE, absolutePath, size };
    return { files: [file], issues: sizeIssues([file]) } satisfies FoundFiles;
  }
  const result = yield* findFiles("site", input);
  if (!result.files.some((file) => file.path === ENTRY_FILE)) {
    result.issues.push(error("MISSING_ENTRY", ENTRY_FILE, "is required at the top level"));
  }
  return result;
});

/** Reads editable source. Files that must not be uploaded are left out with a warning. */
export const readSource = (input: string) => Effect.flatMap(findFiles("source", input), hashFiles);

/**
 * A link is looked at itself, not followed, unless there is a slash at its end. The way to it may lead
 * through others, so this also tells the real path, for reading just what was looked at. Null if
 * there is nothing to look at.
 */
const inspect = Effect.fn("inspect")(
  function* (path: string) {
    const fs = yield* FileSystem.FileSystem;
    const { type, size } = yield* fs.lstat(path);
    return { type, size: Number(size), absolutePath: yield* fs.realPath(path) };
  },
  Effect.catch(() => Effect.succeed(null)),
);

const findFiles = Effect.fn("findFiles")(function* (kind: FileKind, root: string) {
  const fs = yield* FileSystem.FileSystem;
  const files: FoundFile[] = [];
  const issues: Issue[] = [];
  const reject = (path: string, message: string) =>
    issues.push({
      level: kind === "source" ? "warning" : "error",
      code: "FORBIDDEN_FILE",
      path,
      message,
    });

  const visit = Effect.fnUntraced(function* (
    folder: string,
    prefix: string,
  ): Effect.fn.Return<void, PlatformError> {
    const entries = yield* fs.readDirectoryEntries(folder);
    for (const entry of entries.toSorted((a, b) => (a.name < b.name ? -1 : 1))) {
      // Someone passed the wrong folder. Listing the rest of the disk would not help them.
      if (files.length > LIMITS.filesPerVersion) return;
      if (SYSTEM_FILES.has(entry.name)) continue;
      // macOS may store names decomposed. The stored path is always NFC.
      const path = prefix + entry.name.normalize("NFC");
      const problem = pathProblem(kind, path);
      if (problem) reject(path, problem);
      else if (entry.type === "Directory") yield* visit(join(folder, entry.name), `${path}/`);
      else if (entry.type !== "File") reject(path, "links and special files must not be uploaded");
      else if (kind === "site" && !siteMediaType(path)) reject(path, "file type is not supported");
      else {
        const absolutePath = join(folder, entry.name);
        const { size } = yield* fs.lstat(absolutePath);
        files.push({ kind, path, absolutePath, size: Number(size) });
      }
    }
  });
  const start = yield* inspect(root);
  if (start?.type !== "Directory") {
    issues.push(error("INVALID_INPUT", root, "is not a file or folder"));
    return { files, issues };
  }
  yield* visit(start.absolutePath, "");

  const paths = files.map((file) => file.path);
  const collision = findPathCollision(paths);
  if (collision)
    issues.push(
      error("PATH_COLLISION", collision[1], `differs from ${collision[0]} only by letter case`),
    );
  const unwritable = collision ? null : findUnwritable(paths);
  if (unwritable) issues.push(error("UNWRITABLE_PATH", unwritable.path, unwritable.reason));
  issues.push(...sizeIssues(files));
  return { files, issues };
});

/** Reads the files to identify their content, unless they are too many or too large to publish. */
const hashFiles = Effect.fn("hashFiles")(function* ({ files, issues }: FoundFiles) {
  const fs = yield* FileSystem.FileSystem;
  if (issues.some(({ code }) => code === "TOO_LARGE" || code === "TOO_MANY_FILES")) {
    return { files: [], issues } satisfies LocalFiles;
  }
  const hashed: LocalFile[] = [];
  for (const file of files) {
    const bytes = yield* fs.readFile(file.absolutePath);
    hashed.push({ ...file, size: bytes.length, sha256: yield* sha256Hex(bytes) });
  }
  return { files: hashed, issues } satisfies LocalFiles;
});

function sizeIssues(files: readonly FoundFile[]): Issue[] {
  const issues = files
    .filter((file) => file.size > LIMITS.fileBytes)
    .map((file) => error("TOO_LARGE", file.path, `is larger than ${LIMITS.fileBytes / 1e6} MB`));
  return [...issues, ...totalIssues(files)];
}

/** The page and its source are published together, so these limits are about both. */
export function totalIssues(files: readonly FoundFile[]): Issue[] {
  const issues: Issue[] = [];
  const total = files.reduce((sum, file) => sum + file.size, 0);
  if (total > LIMITS.versionBytes) {
    issues.push(error("TOO_LARGE", ".", `is larger than ${LIMITS.versionBytes / 1e6} MB in total`));
  }
  if (files.length > LIMITS.filesPerVersion) {
    issues.push(error("TOO_MANY_FILES", ".", `has more than ${LIMITS.filesPerVersion} files`));
  }
  return issues;
}

function error(code: string, path: string, message: string): Issue {
  return { level: "error", code, path, message };
}
