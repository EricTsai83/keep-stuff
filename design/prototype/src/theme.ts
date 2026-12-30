import { useSyncExternalStore } from "react"

export type Theme = "light" | "dark" | "system"

const system = matchMedia("(prefers-color-scheme: dark)")
const listeners = new Set<() => void>()
let theme: Theme = "system"

const shown = () => (theme === "system" ? (system.matches ? "dark" : "light") : theme)

function apply() {
  const { body } = document
  body.classList.add("still")
  // On <body>, so menus and dialogs that open outside the app get the same colours.
  body.dataset.theme = shown()
  void body.offsetWidth
  body.classList.remove("still")
  for (const listener of listeners) listener()
}

export function setTheme(next: Theme) {
  theme = next
  try {
    localStorage.setItem("theme", next)
  } catch {
    // Storage is blocked. The choice then lasts until the page is closed.
  }
  apply()
}

/** Runs before the first paint, so the page never starts in the wrong colours. */
export function startTheme(fromAddress: string | null) {
  let saved: string | null = null
  try {
    saved = localStorage.getItem("theme")
  } catch {
    // Storage is blocked: follow the system.
  }
  const start = fromAddress ?? saved
  theme = start === "light" || start === "dark" ? start : "system"
  system.addEventListener("change", apply)
  apply()
}

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useTheme() {
  return {
    theme: useSyncExternalStore(subscribe, () => theme),
    shown: useSyncExternalStore(subscribe, shown),
  }
}
