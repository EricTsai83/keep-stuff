import { cn } from "cn";
import { X } from "lucide-react";
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useFocused } from "./focused.ts";
import { Button } from "./ui/button.tsx";

export type News = { text: string; button: ReactNode };

/**
 * Says something in the place of what stands there. That only becomes invisible and stays as it was,
 * so it takes up the same room and nothing moves.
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
  const before = useRef(children);
  useEffect(() => {
    if (!news) before.current = children;
  });
  const [focused, watching] = useFocused(box);
  // What had the focus may have become invisible, or have given way to another button.
  useLayoutEffect(() => {
    const button = box.current?.querySelector<HTMLElement>("[data-news] :is(button, a)");
    if (button && focused()) button.focus({ preventScroll: true });
  });
  return (
    <div
      ref={box}
      {...watching}
      className={cn("grid min-w-0 grid-cols-1 items-center *:[grid-area:1/1]", className)}
    >
      <div
        data-news
        className={cn(
          "flex min-w-0 items-center justify-between gap-3",
          // With hardly any room, over all of the nearest box that is positioned.
          news && "max-[18rem]:absolute max-[18rem]:inset-x-2 max-[18rem]:inset-y-0",
        )}
      >
        {/* There from the start, so that what it says later is read out. */}
        <span
          role="status"
          title={news?.text}
          className="line-clamp-2 min-w-0 text-[0.8125rem] leading-4"
        >
          {news?.text}
        </span>
        {news && <span className="shrink-0">{news.button}</span>}
      </div>
      {/* At once. A button that only fades away would still be pressed instead of the new one. */}
      <div className={cn("min-w-0", news && "invisible **:transition-none")}>
        {news ? before.current : children}
      </div>
    </div>
  );
}

/**
 * Says something on top of a page at its full size, so that nothing around it moves or gives way.
 * As it covers a part of that page, it can be closed, and comes back only with something else to say.
 * With more room it is in the corner, where there is hardly ever text.
 */
export function NewsToast({ news }: { news: News | null }) {
  const box = useRef<HTMLDivElement>(null);
  const text = news?.text ?? null;
  const [closed, setClosed] = useState<string | null>(null);
  useEffect(() => {
    if (text === null) setClosed(null);
  }, [text]);
  const shown = text === closed ? null : news;
  const [focused, watching] = useFocused(box);
  // The button that had the focus may have given way to another one.
  useLayoutEffect(() => {
    const button = box.current?.querySelector<HTMLElement>("[data-news] :is(button, a)");
    const had = focused();
    if (button && had && !had.isConnected) button.focus({ preventScroll: true });
  });
  const close = () => {
    setClosed(text);
    // The button that was pressed is gone.
    document.querySelector<HTMLElement>("main iframe")?.focus({ preventScroll: true });
  };
  return (
    <div
      ref={box}
      {...watching}
      // Other notices keep clear of it. See styles.css.
      data-news-toast={shown ? "" : undefined}
      className="pointer-events-none fixed inset-x-0 bottom-0 z-40 flex justify-center p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] two:justify-end two:p-4"
    >
      <div
        className={cn(
          shown &&
            "pointer-events-auto flex max-w-full items-center gap-2 rounded-lg border bg-popover p-1.5 pl-3 text-popover-foreground shadow-lg duration-200 animate-in fade-in-0 slide-in-from-bottom-2 max-[18rem]:flex-wrap max-[18rem]:justify-end",
        )}
      >
        {/* There from the start, so that what it says later is read out. */}
        <span role="status" className="min-w-0 text-[0.8125rem] max-[18rem]:basis-full">
          {shown?.text}
        </span>
        {shown && (
          <>
            <span data-news className="shrink-0">
              {shown.button}
            </span>
            <Button
              variant="ghost"
              size="icon-sm"
              title="Close"
              aria-label="Close"
              onClick={close}
              className="text-muted-foreground"
            >
              <X />
            </Button>
          </>
        )}
      </div>
    </div>
  );
}
