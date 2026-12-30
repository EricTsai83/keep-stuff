import type { RouterHistory } from "@tanstack/react-router";

/**
 * What "back" means here, beyond what the router does. The page in a preview has a history of its
 * own, which the browser mixes with this one: one step back may only move inside that page. The
 * Navigation API counts the steps of this page alone. In a browser without it, such a page can take
 * up a step.
 */
const steps = "navigation" in window ? window.navigation : null;

/** Menus, lists of choices and dialogs, as long as they are not fading out already. */
const hasPopup = () =>
  [
    ...document.querySelectorAll("[role=menu],[role=listbox],[role=dialog],[role=alertdialog]"),
  ].some((element) => element.closest("[data-open]"));

/** Asked for by the page itself, so nothing on top is in the way. */
let closing = false;

/**
 * "Back" first closes what is on top, by the same rules as Escape: a question that is being answered
 * stays, and so does a token nobody has copied. The router only hears of what is left after that.
 */
export function closePopupsFirst(history: RouterHistory): () => void {
  const stop = new AbortController();
  const { signal } = stop;
  /** The entry that is shown. */
  let key = steps?.currentEntry?.key;
  let returning = false;
  steps?.addEventListener(
    "currententrychange",
    ({ navigationType }) => {
      if (navigationType !== "traverse") key = steps.currentEntry?.key;
    },
    { signal },
  );
  addEventListener(
    "popstate",
    (event) => {
      const isBlocked = !returning && !closing && hasPopup();
      if (!returning && !isBlocked) key = steps?.currentEntry?.key;
      else event.stopImmediatePropagation();
      closing = false;
      returning = isBlocked;
      if (!isBlocked) return;
      if (steps && key) steps.traverseTo(key);
      else {
        const { __TSR_index: shown } = history.location.state;
        // An address typed by hand is a new entry, which knows nothing yet.
        const next = (event.state as { __TSR_index?: number } | null)?.__TSR_index ?? shown + 1;
        window.history.go(shown - next);
      }
      const press = new KeyboardEvent("keydown", { key: "Escape", bubbles: true });
      (document.activeElement ?? document.body).dispatchEvent(press);
    },
    // Before the router's.
    { capture: true, signal },
  );
  return () => stop.abort();
}

/** Goes one step back if that is where this address was shown, and says whether it was. */
export function stepBackTo(path: string): boolean {
  const before = steps?.entries()[(steps.currentEntry?.index ?? 0) - 1];
  if (!steps || !before?.url || new URL(before.url).pathname !== path) return false;
  closing = true;
  steps.back();
  return true;
}
