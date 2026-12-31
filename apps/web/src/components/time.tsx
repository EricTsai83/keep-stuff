import { exact, inline, moment } from "../time.ts";
import { useInBrowser } from "./in-browser.ts";

type Props = {
  at: string;
  /** What happened then. Said only where there is room for a sentence. */
  what?: string;
};

/** The server writes UTC, and the browser replaces it with the time where the reader is. */
export function Time({ at, what }: Props) {
  const here = useInBrowser();
  const universal = `${at.slice(0, 16).replace("T", " ")} UTC`;
  const short = here ? moment(at) : universal;
  return (
    <time dateTime={at} title={here ? exact(at) : undefined}>
      {what ? (
        <>
          <span className="max-two:hidden">
            {what} {here ? inline(at) : universal}
          </span>
          <span className="two:hidden">{short}</span>
        </>
      ) : (
        short
      )}
    </time>
  );
}
