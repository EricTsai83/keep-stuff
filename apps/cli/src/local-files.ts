import { lstat, readdir, readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import {
  ENTRY_FILE,
  type FileKind,
  type FileRef,
  findPathCollision,
  LIMITS,
  pathProblem,
  sha256Hex,
  siteMediaType,
} from "@keepstuff/core";
import type { Issue } from "./validate.ts";

export type LocalFile = FileRef & { absolutePath: string; size: number };
export type LocalFiles = { files: LocalFile[]; issues: Issue[] };

/** Files the operating system scatters around. Nobody means to publish them. */
const SYSTEM_FILES = new Set([".DS_Store", "Thumbs.db", "desktop.ini"]);

/** Reads a page: one HTML file, or a folder with an index.html. */
export async function readSite(input: string): Promise<LocalFiles> {
  const stats = await lstat(input).catch(() => null);
  if (stats?.isFile()) {
    if (!/\.html?$/i.test(input)) {
      return {
        files: [],
        issues: [error("INVALID_INPUT", basename(input), "is not an HTML file")],
      };
    }
    const file = await readLocalFile("site", ENTRY_FILE, input);
    return { files: [file], issues: sizeIssues([file]) };
  }
  const result = await readFolder("site", input);
  if (!result.files.some((file) => file.path === ENTRY_FILE)) {
    result.issues.push(error("MISSING_ENTRY", ENTRY_FILE, "is required at the top level"));
  }
  return result;
}

/** Reads editable source. Files that must not be uploaded are left out with a warning. */
export function readSource(input: string): Promise<LocalFiles> {
  return readFolder("source", input);
}

async function readFolder(kind: FileKind, root: string): Promise<LocalFiles> {
  const files: LocalFile[] = [];
  const issues: Issue[] = [];
  const reject = (path: string, message: string) =>
    issues.push({
      level: kind === "source" ? "warning" : "error",
      code: "FORBIDDEN_FILE",
      path,
      message,
    });

  const visit = async (folder: string, prefix: string) => {
    const entries = await readdir(folder, { withFileTypes: true });
    for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (SYSTEM_FILES.has(entry.name)) continue;
      // macOS may store names decomposed. The stored path is always NFC.
      const path = prefix + entry.name.normalize("NFC");
      const problem = pathProblem(kind, path);
      if (problem) reject(path, problem);
      else if (entry.isDirectory()) await visit(join(folder, entry.name), `${path}/`);
      else if (!entry.isFile()) reject(path, "links and special files must not be uploaded");
      else if (kind === "site" && !siteMediaType(path)) reject(path, "file type is not supported");
      else files.push(await readLocalFile(kind, path, join(folder, entry.name)));
    }
  };
  const isFolder = await lstat(root).then(
    (stats) => stats.isDirectory(),
    () => false,
  );
  if (!isFolder)
    return { files, issues: [error("INVALID_INPUT", root, "is not a file or folder")] };
  await visit(root, "");

  const collision = findPathCollision(files.map((file) => file.path));
  if (collision)
    issues.push(
      error("PATH_COLLISION", collision[1], `differs from ${collision[0]} only by letter case`),
    );
  issues.push(...sizeIssues(files));
  return { files, issues };
}

async function readLocalFile(
  kind: FileKind,
  path: string,
  absolutePath: string,
): Promise<LocalFile> {
  const bytes = await readFile(absolutePath);
  return { kind, path, absolutePath, size: bytes.length, sha256: await sha256Hex(bytes) };
}

function sizeIssues(files: LocalFile[]): Issue[] {
  const issues = files
    .filter((file) => file.size > LIMITS.fileBytes)
    .map((file) => error("TOO_LARGE", file.path, `is larger than ${LIMITS.fileBytes / 1e6} MB`));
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
