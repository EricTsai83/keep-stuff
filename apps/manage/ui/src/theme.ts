import { useSyncExternalStore } from "react";

type Theme = "light" | "dark";

/** Shared with the public pages, which follow the same choice. See theme.js in the content Worker. */
const KEY = "keepstuff-theme";
const system = matchMedia("(prefers-color-scheme: dark)");
const listeners = new Set<() => void>();
/** Null until somebody uses the button: then the system decides. */
let chosen: Theme | null = null;

const shown = (): Theme => chosen ?? (system.matches ? "dark" : "light");

function apply() {
  const page = document.documentElement;
  page.classList.add("still");
  page.dataset.theme = shown();
  void page.offsetWidth;
  page.classList.remove("still");
  for (const listener of listeners) listener();
}

function read() {
  try {
    const saved = localStorage.getItem(KEY);
    chosen = saved === "light" || saved === "dark" ? saved : null;
  } catch {
    // Storage is blocked: follow the system.
  }
  apply();
}

export function setTheme(next: Theme) {
  chosen = next;
  try {
    localStorage.setItem(KEY, next);
  } catch {
    // Storage is blocked. The choice then lasts until the page is closed.
  }
  apply();
}

/** Runs before the first paint, so the page never starts in the wrong colours. */
export function startTheme() {
  system.addEventListener("change", apply);
  // Another tab, or a public page that is left with the back button.
  addEventListener("storage", read);
  addEventListener("pageshow", read);
  read();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export const useTheme = () => useSyncExternalStore(subscribe, shown);
