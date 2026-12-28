import { ENTRY_FILE, RESERVED_SITE_FILE } from "@keepstuff/core";

/** A folder URL without its slash. Relative links only resolve inside a folder. */
type Redirect = { type: "redirect"; location: string };

/** KeepStuff's own public pages. They share a host name with the management UI. */
export type SiteRoute =
  | Redirect
  | { type: "home" }
  | { type: "index" }
  | { type: "share"; publicId: string }
  | { type: "versions"; publicId: string };

/** Author-made files. They only ever exist on the content host. */
export type ContentRoute =
  | Redirect
  | { type: "manifest"; publicId: string; version: number }
  | { type: "file"; publicId: string; version: number; path: string }
  | { type: "preview"; token: string; path: string };

const ITEM = /^\/a\/(?<publicId>[a-z0-9-]{1,100})(?<rest>\/.*)?$/s;
const VERSION = /^\/v\/(?<version>[1-9]\d{0,8})(?<rest>\/.*)?$/s;
const PREVIEW = /^\/p\/(?<token>[\w.-]{1,500})(?<rest>\/.*)?$/s;

const addSlash = ({ pathname, search }: URL): Redirect => ({
  type: "redirect",
  location: `${pathname}/${search}`,
});

export function parseSiteRoute(url: URL): SiteRoute | null {
  const { pathname } = url;
  if (pathname === "/explore/") return { type: "home" };
  if (pathname === "/explore/index.json") return { type: "index" };

  const item = ITEM.exec(pathname)?.groups;
  if (!item?.publicId) return null;
  const { publicId, rest } = item;
  if (!rest) return addSlash(url);
  if (rest === "/") return { type: "share", publicId };
  if (rest === "/versions.json") return { type: "versions", publicId };
  return null;
}

export function parseContentRoute(url: URL): ContentRoute | null {
  const { pathname } = url;
  const preview = PREVIEW.exec(pathname)?.groups;
  if (preview?.token) {
    if (!preview.rest) return addSlash(url);
    const path = filePath(preview.rest);
    return path === null ? null : { type: "preview", token: preview.token, path };
  }

  const item = ITEM.exec(pathname)?.groups;
  const groups = VERSION.exec(item?.rest ?? "")?.groups;
  if (!item?.publicId || !groups) return null;
  if (!groups.rest) return addSlash(url);
  const { publicId } = item;
  const version = Number(groups.version);
  const path = filePath(groups.rest);
  if (path === null) return null;
  if (path === RESERVED_SITE_FILE) return { type: "manifest", publicId, version };
  return { type: "file", publicId, version, path };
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
