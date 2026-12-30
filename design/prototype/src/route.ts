import { useSyncExternalStore, type MouseEvent } from "react"

export type Route = {
  page: "library" | "settings" | "public" | "read"
  item: string | null
  view: "list" | "grid"
  /** Only matters on narrow screens, where an item covers the list. */
  detail: boolean
  /** An older version or the draft, in the library as well as on the reader page. */
  version: number | "draft" | null
}

/** `state` shows situations that sample data alone does not: see the README. */
const start = new URLSearchParams(location.hash.slice(1))
const states = start.get("state")
/** Several can be joined with commas, as two things can be wrong at once. */
export const scenario = (name: string) => (states ?? "").split(",").includes(name)
export const startOptions = start

const parse = (hash: string): Route => {
  const o = new URLSearchParams(hash.slice(1))
  const page = o.get("page")
  const version = o.get("version")
  return {
    page: page === "settings" || page === "public" || page === "read" ? page : "library",
    item: o.get("item"),
    view: o.get("view") === "grid" ? "grid" : "list",
    detail: o.has("detail"),
    version: version === "draft" ? "draft" : Number(version) || null,
  }
}

let route = parse(location.hash)
const listeners = new Set<() => void>()
const tell = () => {
  for (const listener of listeners) listener()
}

/** Where this entry is in the history, to be able to return to it. */
let index: number = history.state?.index ?? 0
const remember = (state: object) => {
  try {
    history.replaceState({ ...history.state, ...state }, "")
  } catch {
    // The same frame as below.
  }
}
remember({ index })

/** Menus, lists of choices and dialogs, as long as they are not fading out already. */
const popup = () =>
  [
    ...document.querySelectorAll("[role=menu],[role=listbox],[role=dialog],[role=alertdialog]"),
  ].some((element) => element.closest("[data-open]"))
let returning = false

addEventListener("popstate", () => {
  if (returning) {
    returning = false
    return
  }
  // An address typed by hand is a new entry, which knows nothing yet.
  const to: number = history.state?.index ?? index + 1
  // "Back" first closes what is on top, by the same rules as Escape: a question that is being
  // answered stays, and so does a token nobody has copied.
  if (popup() && !closing) {
    returning = true
    history.go(index - to)
    const { activeElement } = document
    activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
    return
  }
  closing = false
  index = to
  if (history.state?.index === undefined) remember({ index })
  const next = parse(location.hash)
  // Back in the list, the item that was open stays selected. A version belongs to its own item.
  const closed = route.page === "library" && route.detail && next.page === "library" && !next.detail
  const item = (!closed && next.item) || route.item
  const same = !closed || (next.item === item && next.version === route.version)
  route = { ...next, item, version: same ? next.version : null }
  if (closed) {
    try {
      history.replaceState(history.state, "", address(route))
    } catch {
      // The same frame as below.
    }
  }
  if (instead !== undefined) {
    go({ item: instead, detail: false, version: null }, "replace")
    instead = undefined
    return
  }
  tell()
})

function address(route: Route) {
  const o = new URLSearchParams()
  if (states) o.set("state", states)
  if (route.page !== "library") o.set("page", route.page)
  const hasItem = route.page === "library" || route.page === "read"
  if (route.item && hasItem) o.set("item", route.item)
  if (route.view !== "list") o.set("view", route.view)
  if (route.version) o.set("version", String(route.version))
  if (route.detail) o.set("detail", "")
  return `#${o}`
}

/** Another item or page starts at the current version. */
const after = (next: Partial<Route>): Route => {
  const moved = (next.item ?? route.item) !== route.item || (next.page ?? route.page) !== route.page
  return { ...route, ...(moved && { detail: false, version: null }), ...next }
}

export function go(next: Partial<Route>, how: "push" | "replace" = "push") {
  // Closing an item goes one step back only if that step is the list.
  const fromList = how === "push" && route.page === "library" && !route.detail && !!next.detail
  // The way back leads to the item that was opened, not to the one before it.
  const version = next.item === route.item ? route.version : null
  const behind = fromList && next.item ? address({ ...route, item: next.item, version }) : null
  route = after(next)
  if (how === "push") index++
  try {
    if (behind) history.replaceState(history.state, "", behind)
    history[how === "push" ? "pushState" : "replaceState"](
      how === "push" ? { fromList, index } : history.state,
      "",
      address(route),
    )
  } catch {
    // A frame without an address of its own. Everything but the back button still works.
  }
  tell()
}

/** Which item the list should show, once it is reached. */
let instead: string | null | undefined
/** Asked for by the page itself. */
let closing = false

/** Closes an item on a narrow screen, without leaving a second copy of the list behind. */
export function closeItem(next?: string | null) {
  if (history.state?.fromList && route.detail) {
    instead = next
    closing = true
    history.back()
  } else go({ ...(next !== undefined && { item: next }), detail: false, version: null }, "replace")
}

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export const useRoute = () => useSyncExternalStore(subscribe, () => route)

/** For a real link: it can be opened in a new tab, and a plain click stays in the page. */
export const linkTo = (next: Partial<Route>) => ({
  href: address(after(next)),
  onClick: (event: MouseEvent) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey) return
    event.preventDefault()
    go(next)
  },
})
