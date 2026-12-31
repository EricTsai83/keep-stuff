import type { RouterHistory } from "@tanstack/react-router";

declare module "@tanstack/react-router" {
  interface HistoryState {
    /** The item was opened from the list, which is one step back. */
    fromList?: boolean;
  }
}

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

/** How long one step may take, before it is clear that nothing comes. */
const PATIENCE_MS = 500;

/** Goes one step back if that is where the list was, and does `otherwise` if it was not. */
export function stepBackToList(otherwise: () => void) {
  if (!window.history.state?.fromList) return otherwise();
  // The browser can keep what an entry says about itself, and still have lost the one before it.
  if (steps && !steps.canGoBack) return otherwise();
  closing = true;
  const giveUp = () => {
    if (!closing) return;
    // The step was one of the page in the preview, or the browser did not take it.
    closing = false;
    otherwise();
  };
  if (steps) steps.back().committed?.catch(giveUp);
  else window.history.back();
  setTimeout(giveUp, PATIENCE_MS);
}
