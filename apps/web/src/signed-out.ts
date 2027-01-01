import { useSyncExternalStore } from "react";
import { api, isUnauthorized, signOut } from "./api.ts";

const OWNER = "keepstuff-owner";
/** When somebody has last signed out in this browser, and how far that has got. */
const LAST = "keepstuff-signed-out";
/** The server has not said yet whether it worked, and whoever has pressed it may be gone by then. */
const ASKED = "asked";
const DONE = "done";
const FAILED = "failed";
/** By then the server has answered nearly always. If not, coming back to the page asks as well. */
const ANSWERED_MS = 3000;

const last = () => {
  try {
    return localStorage.getItem(LAST);
  } catch {
    return null; // Storage is blocked, or this is the server.
  }
};
const before = last();
const write = (state: string) => {
  try {
    // First, as the others look for it as soon as they hear of this. See app.tsx.
    if (state === DONE) localStorage.removeItem(OWNER);
    localStorage.setItem(LAST, `${state} ${new Date().toISOString()}`);
  } catch {
    // Storage is blocked, so only this window knows.
  }
};

/** From then on nobody is there, also if somebody signs in elsewhere. Loading the page starts over. */
let isOut = false;
const listeners = new Set<() => void>();
function leave() {
  isOut = true;
  for (const listener of listeners) listener();
}

/** Without an answer, nobody knows. */
const isSignedIn = () =>
  api.getSession().then(
    () => true,
    (error) => (isUnauthorized(error) ? false : null),
  );

/** Looks whether somebody has signed out since this page was loaded. */
async function look() {
  const now = last();
  if (isOut || !now || now === before) return;
  if (now.startsWith(DONE)) leave();
  else if (now.startsWith(ASKED) && (await isSignedIn()) === false) leave();
}
const hear = ({ key, newValue }: StorageEvent) => {
  if (key !== LAST) return;
  if (newValue?.startsWith(ASKED)) setTimeout(look, ANSWERED_MS);
  else look();
};

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  addEventListener("storage", hear);
  // Nobody tells a page that the browser only keeps to go back to, or has put to sleep.
  addEventListener("pageshow", look);
  document.addEventListener("visibilitychange", look);
  return () => {
    listeners.delete(listener);
    removeEventListener("storage", hear);
    removeEventListener("pageshow", look);
    document.removeEventListener("visibilitychange", look);
  };
};

/**
 * Whether somebody has signed out since this page was loaded, in this window or in another one. A
 * sign-in that has only expired is something else: nobody meant to leave, so what they look at stays.
 */
export const useHasSignedOut = () => useSyncExternalStore(subscribe, () => isOut);

/** Signs out, and tells every window of this browser. Throws if that did not work. */
export async function signOutEverywhere() {
  write(ASKED);
  try {
    await signOut();
  } catch (error) {
    // It may have worked, and only the answer was lost.
    const isIn = await isSignedIn();
    if (isIn) write(FAILED);
    if (isIn !== false) throw error;
  }
  write(DONE);
  leave();
}
