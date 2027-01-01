import { ENTRY_FILE, RESERVED_SITE_FILE, SHARE_KEY_PARAMETER } from "@keepstuff/core";
import type { ReaderAddress } from "@keepstuff/store";
import type { Calm } from "./calm.ts";

/** A folder URL without its slash. Relative links only resolve inside a folder. */
type Redirect = { type: "redirect"; location: string };

/** What the website has for everyone, as documents. It makes the pages from them. */
export type SiteRoute =
  | { type: "index" }
  | { type: "latest"; address: ReaderAddress }
  | { type: "versions"; address: ReaderAddress };

/** Author-made files. They only ever exist on the content host. */
export type ContentRoute =
  | Redirect
  | { type: "manifest"; name: string; version: number }
  | { type: "file"; name: string; version: number; path: string }
  | { type: "preview"; token: string; path: string }
  | { type: "thumbnail"; itemId: string; name: string };

const ITEM = /^\/a\/(?<name>[a-z0-9-]{1,100})(?<rest>\/.*)?$/s;
const VERSION = /^\/v\/(?<version>[1-9]\d{0,8})(?<rest>\/.*)?$/s;
const PREVIEW = /^\/p\/(?<token>[\w.-]{1,500})(?<rest>\/.*)?$/s;

const THUMBNAIL = /^\/t\/(?<itemId>[a-z0-9-]{1,100})\/(?<name>[\w-]{1,100}\.webp)$/;

const CALM = /^(\/(calm|still))(\/.*)$/s;

const addSlash = ({ pathname, search }: URL): Redirect => ({
  type: "redirect",
  location: `${pathname}/${search}`,
});

export function parseSiteRoute({ pathname, searchParams }: URL): SiteRoute | null {
  if (pathname === "/explore/index.json") return { type: "index" };

  const item = ITEM.exec(pathname)?.groups;
  if (!item?.name) return null;
  const { name, rest } = item;
  const address = { name, key: searchParams.get(SHARE_KEY_PARAMETER) };
  if (rest === "/latest.json") return { type: "latest", address };
  if (rest === "/versions.json") return { type: "versions", address };
  return null;
}

/** Takes the part off that says how a page is shown. What is left is the address of the page. */
export function splitCalm(url: URL): { calm: Calm | null; prefix: string; page: URL } {
  const [, prefix = "", calm = null, rest] = CALM.exec(url.pathname) ?? [];
  const page = new URL(url);
  if (rest) page.pathname = rest;
  return { calm: calm as Calm | null, prefix, page };
}

export function parseContentRoute(url: URL): ContentRoute | null {
  const { pathname } = url;
  const preview = PREVIEW.exec(pathname)?.groups;
  if (preview?.token) {
    if (!preview.rest) return addSlash(url);
    const path = filePath(preview.rest);
    return path === null ? null : { type: "preview", token: preview.token, path };
  }

  const thumbnail = THUMBNAIL.exec(pathname)?.groups;
  if (thumbnail?.itemId && thumbnail.name) {
    return { type: "thumbnail", itemId: thumbnail.itemId, name: thumbnail.name };
  }

  const item = ITEM.exec(pathname)?.groups;
  const groups = VERSION.exec(item?.rest ?? "")?.groups;
  if (!item?.name || !groups) return null;
  if (!groups.rest) return addSlash(url);
  const { name } = item;
  const version = Number(groups.version);
  const path = filePath(groups.rest);
  if (path === null) return null;
  if (path === RESERVED_SITE_FILE) return { type: "manifest", name, version };
  return { type: "file", name, version, path };
}

/** Turns a URL path into a stored path. A folder means its entry file. */
function filePath(urlPath: string): string | null {
  try {
    const path = decodeURIComponent(urlPath.slice(1));
    return path === "" || path.endsWith("/") ? path + ENTRY_FILE : path;
  } catch {
    return null;
  }
}
