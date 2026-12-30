import { useSyncExternalStore } from "react";

type Theme = "light" | "dark";

/**
 * theme.js in packages/theme decides which one it is, before anything is painted, and writes it on
 * the page. It also follows the system, and another tab.
 */
const read = () => (document.documentElement.dataset.theme === "dark" ? "dark" : "light");

const subscribe = (listener: () => void) => {
  const watch = new MutationObserver(listener);
  watch.observe(document.documentElement, { attributeFilter: ["data-theme"] });
  return () => watch.disconnect();
};

/** Null on the server, which does not know it. */
export const useTheme = () => useSyncExternalStore<Theme | null>(subscribe, read, () => null);

export function setTheme(next: Theme) {
  const page = document.documentElement;
  page.classList.add("still");
  page.dataset.theme = next;
  void page.offsetWidth;
  page.classList.remove("still");
  try {
    localStorage.setItem("keepstuff-theme", next);
  } catch {
    // Storage is blocked. The choice then lasts until the page is closed.
  }
}
