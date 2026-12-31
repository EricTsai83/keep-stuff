import { useSyncExternalStore } from "react";

export type Theme = "light" | "dark";

const page = () => document.documentElement;
const system = () => matchMedia("(prefers-color-scheme: dark)");

/**
 * first.js has read what was chosen from the storage before anything was painted, and follows other
 * tabs. Until somebody has chosen, there is no `data-theme`, and the styles ask the system.
 */
const read = () => (page().dataset.theme ?? (system().matches ? "dark" : "light")) as Theme;

const subscribe = (listener: () => void) => {
  const watch = new MutationObserver(listener);
  watch.observe(page(), { attributeFilter: ["data-theme"] });
  const usual = system();
  usual.addEventListener("change", listener);
  return () => {
    watch.disconnect();
    usual.removeEventListener("change", listener);
  };
};

/** What the page looks like now. On the server nobody knows it. */
export const useTheme = () => useSyncExternalStore<Theme>(subscribe, read, () => "light");

export function setTheme(next: Theme) {
  page().classList.add("still");
  page().dataset.theme = next;
  void page().offsetWidth;
  page().classList.remove("still");
  try {
    localStorage.setItem("keepstuff-theme", next);
  } catch {
    // Storage is blocked. The choice then lasts until the page is closed.
  }
}
