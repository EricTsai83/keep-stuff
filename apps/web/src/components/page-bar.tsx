import { cn } from "cn";
import type { ReactNode } from "react";
import { Logo, ThemeButton } from "./brand.tsx";
import { type News, Swap } from "./news.tsx";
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
  /** Where else to go from this version. */
  beside?: ReactNode;
  /** Said instead of the date, so that the page below never moves. */
  news: News | null;
  /** What can be done with it. */
  children: ReactNode;
};

/** The line above a page at its full size: the same for its owner and for readers. */
export function PageBar(props: Props) {
  const { title, home, version, at, isDraft, note, beside, news, children } = props;
  return (
    <header className="flex min-h-12 shrink-0 items-center gap-3 border-b px-4 py-2 max-two:flex-wrap max-two:gap-y-1">
      {home ? (
        <a href={home} title="What is KeepStuff?" className="block w-6 overflow-hidden">
          <Logo />
        </a>
      ) : (
        <span className="block w-6 overflow-hidden">
          <Logo />
        </span>
      )}
      <div className="flex min-w-0 flex-1 gap-x-3 max-two:order-1 max-two:basis-full max-two:flex-col two:items-center">
        <h1
          className="font-medium break-words outline-none max-two:line-clamp-2 two:truncate"
          title={title}
        >
          {title}
        </h1>
        {/* On a phone as high as a button from the start. */}
        <Swap news={news} className="max-two:min-h-10 two:max-w-full two:shrink-0">
          <div className="flex items-center gap-3 max-two:justify-between">
            <p className="text-[0.8125rem] text-muted-foreground max-[18rem]:shrink two:whitespace-nowrap">
              {/* Next to something else a long date takes two lines, which are no higher than that. */}
              <span className={cn("fact", !beside && "min-[18rem]:whitespace-nowrap")}>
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
        </Swap>
      </div>
      <div className="ml-auto flex max-w-full shrink-0 flex-wrap items-center justify-end gap-1">
        {children}
        <ThemeButton />
      </div>
    </header>
  );
}
