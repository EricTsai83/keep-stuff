import { clock, day, exact, inline, moment } from "../time.ts";
import { useInBrowser } from "./in-browser.ts";

type Props = {
  at: string;
  /** What happened then. Said only where there is room for a sentence. A phone shows only the day. */
  what?: string;
};

/** The server writes UTC, and the browser replaces it with the time where the reader is. */
export function Time({ at, what }: Props) {
  const here = useInBrowser();
  const universal = `${at.slice(0, 16).replace("T", " ")} UTC`;
  return (
    <time dateTime={at} title={here ? exact(at) : undefined}>
      {what ? (
        <>
          <span className="max-lg:hidden">
            {what} {here ? inline(at) : universal}
          </span>
          <span className="lg:hidden">
            {here ? day(at) : at.slice(0, 10)}
            <span className="max-two:hidden">{here ? `, ${clock(at)}` : universal.slice(10)}</span>
          </span>
        </>
      ) : here ? (
        moment(at)
      ) : (
        universal
      )}
    </time>
  );
}
