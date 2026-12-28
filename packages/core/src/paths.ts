import { LIMITS } from "./limits.ts";

export const FILE_KINDS = ["site", "source"] as const;
export type FileKind = (typeof FILE_KINDS)[number];

export const ENTRY_FILE = "index.html";
/** Served by KeepStuff itself next to the entry file. */
export const RESERVED_SITE_FILE = "manifest.json";

const FORBIDDEN_SEGMENTS = new Set(["node_modules", "__macosx"]);
const ALLOWED_HIDDEN_SOURCE_FILES = new Set([".gitignore", ".editorconfig", ".nvmrc"]);
const PRIVATE_KEY_FILE = /(^id_(rsa|dsa|ecdsa|ed25519)|\.(pem|key|p12|pfx|keystore|jks))$/i;
// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what this rejects
const UNSAFE_CHARACTERS = /[\u0000-\u001f\u007f\\:]/;

/** Returns the reason a relative path must not be stored, or null when it is fine. */
export function pathProblem(kind: FileKind, path: string): string | null {
  if (path === "" || path.length > LIMITS.pathLength) return "path is empty or too long";
  if (UNSAFE_CHARACTERS.test(path)) return "path contains an unsafe character";
  if (path !== path.normalize("NFC")) return "path is not NFC-normalized";

  const segments = path.split("/");
  for (const segment of segments) {
    if (segment === "" || segment === "." || segment === "..")
      return "path is not a clean relative path";
    if (FORBIDDEN_SEGMENTS.has(segment.toLowerCase())) return `"${segment}" must not be uploaded`;
    if (
      segment.startsWith(".") &&
      !(kind === "source" && ALLOWED_HIDDEN_SOURCE_FILES.has(segment))
    ) {
      return "hidden files must not be uploaded";
    }
  }
  if (PRIVATE_KEY_FILE.test(segments.at(-1) ?? "")) return "file looks like a private key";
  if (kind === "site" && path.toLowerCase() === RESERVED_SITE_FILE) {
    return `"${RESERVED_SITE_FILE}" is reserved at the top level`;
  }
  return null;
}

/** Finds paths that would collide on a case-insensitive file system. */
export function findPathCollision(paths: Iterable<string>): [string, string] | null {
  const seen = new Map<string, string>();
  for (const path of paths) {
    const key = path.toLowerCase();
    const other = seen.get(key);
    if (other !== undefined) return [other, path];
    seen.set(key, path);
  }
  return null;
}

export function encodePath(path: string): string {
  return path.split("/").map(encodeURIComponent).join("/");
}
