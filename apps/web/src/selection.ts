import { useSyncExternalStore } from "react";

/**
 * The item that the library shows while its address names none: the last one that was open. It stays
 * after a visit to another page.
 */
let selected: string | null = null;
const listeners = new Set<() => void>();

export function select(id: string | null) {
  selected = id;
  for (const listener of listeners) listener();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export const useSelected = () => useSyncExternalStore(subscribe, () => selected);
