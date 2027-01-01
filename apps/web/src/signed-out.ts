import { useSyncExternalStore } from "react";
import { api, isUnauthorized, signOut } from "./api.ts";

const OWNER = "keepstuff-owner";
/** When somebody has last signed out in this browser. Only the next time replaces it. */
const LAST = "keepstuff-signed-out";
/**
 * When somebody has pressed it, as long as it is not known whether that worked. They may have closed
 * the window before the server answered, so the others find out by themselves.
 */
const PRESSED = "keepstuff-signing-out";
const AGAIN_MS = 3000;
/** Whoever is still signed in by then has not signed out. */
const SETTLED_MS = 60_000;

const read = (key: string) => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null; // Storage is blocked, or this is the server.
  }
};
const write = (key: string, value: string | null) => {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // Storage is blocked, so only this window knows.
  }
};
const before = read(LAST);

/** From then on nobody is there, also if somebody signs in elsewhere. Loading the page starts over. */
let isOut = false;
const listeners = new Set<() => void>();
function leave() {
  isOut = true;
  for (const listener of listeners) listener();
}
/** It is certain now, so every window of this browser hears of it. */
function settle() {
  // First, as the others look for it as soon as they hear of this. See app.tsx.
  write(OWNER, null);
  write(PRESSED, null);
  write(LAST, String(Date.now()));
  leave();
}

/** Without an answer, nobody knows. */
const isSignedIn = () =>
  api.getSession().then(
    () => true,
    (error) => (isUnauthorized(error) ? false : null),
  );

/** Looks whether somebody has signed out since this page was loaded. */
async function look() {
  if (isOut) return;
  const now = read(LAST);
  if (now !== null && now !== before) return leave();
  const pressed = read(PRESSED);
  if (pressed === null) return;
  const isIn = await isSignedIn();
  // Another window may have found out meanwhile, or somebody has pressed it once more.
  if (isOut || read(PRESSED) !== pressed) return;
  if (isIn === false) settle();
  else if (Date.now() - Number(pressed) < SETTLED_MS) lookLater();
  else if (isIn) write(PRESSED, null);
}
let timer: ReturnType<typeof setTimeout> | undefined;
function lookLater() {
  clearTimeout(timer);
  timer = setTimeout(look, AGAIN_MS);
}
const hear = ({ key, newValue }: StorageEvent) => {
  if (key === LAST) look();
  // Nearly always the window where it was pressed says soon that it is done.
  if (key === PRESSED && newValue !== null) lookLater();
};

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  addEventListener("storage", hear);
  // Nobody tells a page that the browser only keeps to go back to, or has put to sleep.
  addEventListener("pageshow", look);
  document.addEventListener("visibilitychange", look);
  // Or one that was still being loaded.
  look();
  return () => {
    listeners.delete(listener);
    clearTimeout(timer);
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

/**
 * For right before somebody signs in. Afterwards nobody could tell whether a sign-out that is still
 * open has worked, as those who ask would hear that somebody is there.
 */
export async function settleSignOut() {
  if (read(PRESSED) !== null && (await isSignedIn()) === false) settle();
}

/** Signs out, and tells every window of this browser. Throws if that did not work. */
export async function signOutEverywhere() {
  write(PRESSED, String(Date.now()));
  // This window finds out like the others if no answer comes, or if it works after all.
  lookLater();
  try {
    await signOut();
  } catch (error) {
    // Only the answer may have been lost.
    if ((await isSignedIn()) !== false) throw error;
  }
  // If it knows already, somebody may have signed in since.
  if (!isOut) settle();
}
