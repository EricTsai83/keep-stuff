import { cn } from "cn";
import type { ReactNode } from "react";
import { Logo, ThemeButton } from "./brand.tsx";
import { type News, NewsToast } from "./news.tsx";
import { Time } from "./time.tsx";

type Props = {
  title: string;
  /** Where the logo leads to. */
  home?: string;
  /** Which one it is. */
  version: ReactNode;
  at: string | null;
  isDraft?: boolean;
  /** Who can see it, if that is not everyone with the link. */
  note?: ReactNode;
  /** Where else to go from this version. On a phone it takes a row of its own, with the version. */
  beside?: ReactNode;
  /** Said on top of the page, so that nothing moves. */
  news: News | null;
  /** What can be done with it. */
  children: ReactNode;
};

/**
 * The line above a page at its full size: the same for its owner and for readers. On a phone it does
 * not show the title, which nearly every page begins with, to leave more room for the page itself.
 */
export function PageBar(props: Props) {
  const { title, home, version, at, isDraft, note, beside, news, children } = props;
  const isOneRow = !beside;
  return (
    <>
      <header
        className={cn(
          "flex min-h-12 shrink-0 items-center gap-3 border-b px-4 py-2 max-two:gap-y-1",
          // Any narrower, the date as the server writes it would take three lines, and move the page.
          isOneRow ? "max-[20rem]:flex-wrap" : "max-two:flex-wrap",
        )}
      >
        {home ? (
          <a href={home} title="What is KeepStuff?" className="block w-6 overflow-hidden">
            <Logo />
          </a>
        ) : (
          <span className="block w-6 overflow-hidden">
            <Logo />
          </span>
        )}
        <div
          className={cn(
            "flex min-w-0 flex-1 items-center gap-x-3",
            isOneRow
              ? "max-[20rem]:order-1 max-[20rem]:basis-full"
              : "max-two:order-1 max-two:basis-full",
          )}
        >
          <h1 className="truncate font-medium outline-none max-two:sr-only" title={title}>
            {title}
          </h1>
          <div className="flex items-center gap-3 max-two:min-h-10 max-two:flex-1 max-two:justify-between two:max-w-full two:shrink-0">
            <p className="text-[0.8125rem] text-muted-foreground max-[18rem]:shrink two:whitespace-nowrap">
              {/* On a phone a long date takes two lines, which are no higher than a button. */}
              <span className="fact">
                {version}
                {at && (
                  <>
                    {" · "}
                    <Time at={at} what={isDraft ? "Saved" : "Published"} />
                  </>
                )}
                {note && " ·"}
              </span>
              {note && (
                <>
                  {" "}
                  <span className="min-[18rem]:whitespace-nowrap">{note}</span>
                </>
              )}
            </p>
            {beside}
          </div>
        </div>
        <div className="ml-auto flex max-w-full shrink-0 flex-wrap items-center justify-end gap-1">
          {children}
          <ThemeButton />
        </div>
      </header>
      <NewsToast news={news} />
    </>
  );
}
