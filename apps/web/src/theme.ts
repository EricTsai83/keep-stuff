import { useSyncExternalStore } from "react";

/** "system" is what the page looks like without `data-theme`: the styles then ask the system. */
export type Theme = "light" | "dark" | "system";

const page = () => document.documentElement;
const system = () => matchMedia("(prefers-color-scheme: dark)");

const usually = () => (system().matches ? "dark" : "light");

/** first.js has read it from the storage before anything was painted, and follows other tabs. */
const read = () => (page().dataset.theme ?? "system") as Theme;

/**
 * Light, dark and the system in turn, starting with the one that looks different now, so that a
 * press always does what it says.
 */
const following = (): Theme => {
  const usual = usually();
  const other = usual === "dark" ? "light" : "dark";
  return { system: other, [other]: usual, [usual]: "system" }[read()] as Theme;
};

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

const shown = () => (read() === "system" ? usually() : read()) as "light" | "dark";

/** What the page looks like now. On the server nobody knows it. */
export const useTheme = () => useSyncExternalStore(subscribe, shown, () => "light" as const);
export const useNextTheme = () => useSyncExternalStore<Theme>(subscribe, following, () => "dark");

export function setTheme(next: Theme) {
  page().classList.add("still");
  if (next === "system") delete page().dataset.theme;
  else page().dataset.theme = next;
  void page().offsetWidth;
  page().classList.remove("still");
  try {
    if (next === "system") localStorage.removeItem("keepstuff-theme");
    else localStorage.setItem("keepstuff-theme", next);
  } catch {
    // Storage is blocked. The choice then lasts until the page is closed.
  }
}
