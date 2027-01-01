import { useSyncExternalStore } from "react";
import { isSignedOut as isRefused, onSignIn } from "./api.ts";
import { askWhoItIs } from "./queries.ts";

const OWNER = "keepstuff-owner";
const LAST = "keepstuff-signed-out";
/** Before the server has answered. Whoever has pressed it may close the window without waiting. */
const ASKED = "asked";
/** By then it has answered nearly always. If not, coming back to the page asks as well. */
const ANSWERED_MS = 3000;

/** When somebody has last signed out in this browser, and how far that has got. */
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
  // It may have failed, so then it takes a refusal as well.
  isOut ||= now !== null && now !== before && (!now.startsWith(ASKED) || isRefused());
  return isOut;
};

const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  const hear = ({ key, newValue }: StorageEvent) => {
    listener();
    if (key === LAST && newValue?.startsWith(ASKED)) setTimeout(askWhoItIs, ANSWERED_MS);
  };
  listeners.add(listener);
  const stop = onSignIn(listener);
  addEventListener("storage", hear);
  // Nobody tells a page that the browser only keeps to go back to, or has put to sleep.
  addEventListener("pageshow", listener);
  document.addEventListener("visibilitychange", listener);
  return () => {
    listeners.delete(listener);
    stop();
    removeEventListener("storage", hear);
    removeEventListener("pageshow", listener);
    document.removeEventListener("visibilitychange", listener);
  };
};

/**
 * Whether somebody has signed out since this page was loaded, in this window or in another one. A
 * sign-in that has only expired is something else: nobody meant to leave, so what they look at stays.
 */
export const useHasSignedOut = () => useSyncExternalStore(subscribe, isSignedOut);

const write = (state: string) => {
  try {
    // First, as the others look for it as soon as they hear of this. See app.tsx.
    if (state !== ASKED) localStorage.removeItem(OWNER);
    localStorage.setItem(LAST, `${state} ${new Date().toISOString()}`);
  } catch {
    // Storage is blocked, so only this window knows.
  }
};

/** Tells every window of this browser that somebody is about to sign out. */
export const willSignOut = () => write(ASKED);
/** Tells them that it is done. */
export function haveSignedOut() {
  isOut = true;
  write("done");
  for (const listener of listeners) listener();
}
