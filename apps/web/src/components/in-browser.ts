import { useSyncExternalStore } from "react";

/** Whether this runs in the reader's browser, which knows and can do more than the server. */
export const useInBrowser = () =>
  useSyncExternalStore(
    () => () => {},
    () => true,
    () => false,
  );
