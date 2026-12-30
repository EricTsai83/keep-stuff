import { exact, moment } from "@keepstuff/theme/time.js";
import { useSyncExternalStore } from "react";

const never = () => () => {};
/** Whether this runs in the reader's browser, which knows more than the server. */
export const useInBrowser = () =>
  useSyncExternalStore(
    never,
    () => true,
    () => false,
  );

/** The server writes UTC, and the browser replaces it with the time where the reader is. */
export function Time({ at }: { at: string }) {
  const here = useInBrowser();
  return (
    <time dateTime={at} title={here ? exact(at) : undefined}>
      {here ? moment(at) : `${at.slice(0, 16).replace("T", " ")} UTC`}
    </time>
  );
}
