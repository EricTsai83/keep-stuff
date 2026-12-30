import { cn } from "cn";
import { type ReactNode, useLayoutEffect, useRef } from "react";
import { useFocused } from "./focused.ts";

export type News = { text: string; button: ReactNode };

/**
 * Says something in the place of what stands there. That only becomes invisible and still takes up
 * its room, so nothing moves.
 */
export function Swap({
  news,
  className,
  children,
}: {
  news: News | null;
  className?: string;
  children: ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const isNews = !!news;
  const [focused, watching] = useFocused(box);
  // What had the focus may have become invisible, or have gone at the same moment.
  useLayoutEffect(() => {
    if (!isNews || !focused()) return;
    box.current
      ?.querySelector<HTMLElement>("[data-news] :is(button, a)")
      ?.focus({ preventScroll: true });
  }, [isNews, focused]);
  return (
    <div
      ref={box}
      {...watching}
      className={cn("grid min-w-0 grid-cols-1 items-center *:[grid-area:1/1]", className)}
    >
      <div data-news className="flex min-w-0 items-center justify-between gap-3">
        {/* There from the start, so that what it says later is read out. */}
        <span role="status" title={news?.text} className="min-w-0 truncate text-[0.8125rem]">
          {news?.text}
        </span>
        {news && <span className="shrink-0">{news.button}</span>}
      </div>
      <div className={cn("min-w-0", news && "invisible")}>{children}</div>
    </div>
  );
}
