import { managePath } from "@keepstuff/core";
import { type MouseEvent, useSyncExternalStore } from "react";

/** A version of an item, by its number, or its draft. */
export type Shown = number | "draft";

export type Route = {
  page: "library" | "settings" | "read" | "unknown";
  /** Stays selected in the list after a visit to another page. */
  item: string | null;
  /** The address names the item. On a narrow screen it then covers the list. */
  detail: boolean;
  /** An older version or the draft, in the library as well as on a page of its own. */
  version: Shown | null;
};

/** What an entry of the browser's history knows besides its address. */
type Entry = { index?: number; fromList?: boolean; item?: string | null };
const entry = () => (history.state ?? {}) as Entry;

// `/items/` was the address of an item until v0.6. Old bookmarks and conversations still use it.
const ITEM = /^\/(?:artifact|items)\/(?<id>[a-z0-9-]+)(?<read>\/read)?\/?$/;

function parse(): Route {
  const { pathname, search } = location;
  const { id, read } = ITEM.exec(pathname)?.groups ?? {};
  const version = new URLSearchParams(search).get("version");
  if (!id) {
    const page =
      pathname === "/" ? "library" : pathname === "/settings" ? "settings" : ("unknown" as const);
    return { page, item: entry().item ?? null, detail: false, version: null };
  }
  return {
    page: read ? "read" : "library",
    item: id,
    detail: !read,
    version:
      version === "draft" ? "draft" : /^[1-9]\d*$/.test(version ?? "") ? Number(version) : null,
  };
}

function address({ page, item, detail, version }: Route): string {
  if (page === "settings") return "/settings";
  if (!item || (page === "library" && !detail)) return "/";
  const query = version ? `?version=${version}` : "";
  return managePath(item) + (page === "read" ? "/read" : "") + query;
}

let route = parse();
const listeners = new Set<() => void>();
const tell = () => {
  for (const listener of listeners) listener();
};

/** Where this entry is in the history, to be able to return to it. */
let index = entry().index ?? 0;
history.replaceState(
  { ...entry(), index },
  "",
  route.page === "unknown" ? undefined : address(route),
);

/** Menus, lists of choices and dialogs, as long as they are not fading out already. */
const hasPopup = () =>
  [
    ...document.querySelectorAll("[role=menu],[role=listbox],[role=dialog],[role=alertdialog]"),
  ].some((element) => element.closest("[data-open]"));
/**
 * The page in a preview has a history of its own, which the browser mixes with this one: one step
 * back may only move inside that page. The Navigation API counts the steps of this page alone. The
 * browser's own "back" button does not, and nobody outside a frame is told that it moved.
 */
const steps = "navigation" in window ? window.navigation : null;
/** This entry, for a way back that does not count steps. */
let key = steps?.currentEntry?.key;
const arrive = (at: number) => {
  index = at;
  key = steps?.currentEntry?.key;
};
/** How long a browser without it may take for one step, before it is clear that nothing comes. */
const PATIENCE_MS = 500;
let returning = false;
/** Asked for by the page itself. */
let closing = false;
/** Which item the list should show, once it is reached. */
let instead: string | null | undefined;

addEventListener("popstate", () => {
  if (returning) {
    returning = false;
    return;
  }
  // An address typed by hand is a new entry, which knows nothing yet.
  const to = entry().index ?? index + 1;
  // "Back" first closes what is on top, by the same rules as Escape: a question that is being
  // answered stays, and so does a token nobody has copied.
  if (hasPopup() && !closing) {
    returning = true;
    if (steps && key) steps.traverseTo(key);
    else history.go(index - to);
    const press = new KeyboardEvent("keydown", { key: "Escape", bubbles: true });
    (document.activeElement ?? document.body).dispatchEvent(press);
    return;
  }
  closing = false;
  arrive(to);
  const next = parse();
  // Back in the list, the item that was open stays selected.
  const closed = route.page === "library" && route.detail && next.page === "library";
  const item = closed && !next.detail ? route.item : (next.item ?? route.item);
  route = { ...next, item };
  history.replaceState({ ...entry(), index, item }, "");
  if (instead !== undefined) {
    const item = instead;
    instead = undefined;
    go({ item, detail: false }, "replace");
    return;
  }
  tell();
});

/** Another item or page starts at the current version. */
const after = (next: Partial<Route>): Route => {
  const moved =
    (next.item ?? route.item) !== route.item || (next.page ?? route.page) !== route.page;
  return { ...route, ...(moved && { detail: false, version: null }), ...next };
};

export function go(next: Partial<Route>, how: "push" | "replace" = "push") {
  // Closing an item goes one step back only if that step is the list.
  const fromList = how === "push" && route.page === "library" && !route.detail && !!next.detail;
  // The way back leads to the item that was opened, not to the one before it.
  if (fromList) history.replaceState({ ...entry(), item: next.item ?? route.item }, "");
  route = after(next);
  const { item } = route;
  if (how === "push") {
    history.pushState({ fromList, index: index + 1, item }, "", address(route));
    arrive(index + 1);
  } else history.replaceState({ ...entry(), item }, "", address(route));
  tell();
}

/** Closes an item on a narrow screen, without leaving a second copy of the list behind. */
export function closeItem(next?: string | null) {
  const close = () =>
    go({ ...(next !== undefined && { item: next }), detail: false, version: null }, "replace");
  if (!entry().fromList || !route.detail) return close();
  instead = next;
  closing = true;
  if (steps) steps.back();
  else {
    history.back();
    setTimeout(() => {
      if (!closing) return;
      closing = false;
      instead = undefined;
      close();
    }, PATIENCE_MS);
  }
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export const useRoute = () => useSyncExternalStore(subscribe, () => route);

/** For a real link: it can be opened in a new tab, and a plain click stays in the page. */
export const linkTo = (next: Partial<Route>) => ({
  href: address(after(next)),
  onClick: (event: MouseEvent) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey) return;
    event.preventDefault();
    go(next);
  },
});
