import { cn } from "cn";
import { type ReactNode, useEffect, useLayoutEffect, useRef } from "react";
import { useFocused } from "./focused.ts";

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
      <div data-news className="flex min-w-0 items-center justify-between gap-3">
        {/* There from the start, so that what it says later is read out. */}
        <span role="status" title={news?.text} className="min-w-0 truncate text-[0.8125rem]">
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
