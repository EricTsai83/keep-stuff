import { useSyncExternalStore } from "react";

const OWNER = "keepstuff-owner";
const LAST = "keepstuff-signed-out";

/** When somebody has last signed out in this browser. */
const last = () => {
  try {
    return localStorage.getItem(LAST);
  } catch {
    return null; // Storage is blocked, or this is the server.
  }
};
const before = last();

/** From then on nobody is there, also if somebody signs in elsewhere. Loading the page starts over. */
let isOut = false;
const isSignedOut = () => {
  const now = last();
  isOut ||= now !== null && now !== before;
  return isOut;
};

const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  addEventListener("storage", listener);
  // Nobody tells a page that the browser only keeps to go back to, or has put to sleep.
  addEventListener("pageshow", listener);
  document.addEventListener("visibilitychange", listener);
  return () => {
    listeners.delete(listener);
    removeEventListener("storage", listener);
    removeEventListener("pageshow", listener);
    document.removeEventListener("visibilitychange", listener);
  };
};

/**
 * Whether somebody has signed out since this page was loaded, in this window or in another one. A
 * sign-in that has only expired is something else: nobody meant to leave, so what they look at stays.
 */
export const useHasSignedOut = () => useSyncExternalStore(subscribe, isSignedOut);

/** Tells every window of this browser. */
export function haveSignedOut() {
  isOut = true;
  try {
    localStorage.removeItem(OWNER); // See app.tsx.
    localStorage.setItem(LAST, new Date().toISOString());
  } catch {
    // Storage is blocked, so only this window knows.
  }
  for (const listener of listeners) listener();
}
