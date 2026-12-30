import { type ItemSummary, WORK_SANDBOX } from "@keepstuff/core";
import { cn } from "cn";
import { FileText } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { focusLater, neverFocus } from "../../../../content/public/_keepstuff/focus.js";
import { addThumbnail, HEIGHT, WIDTH } from "../../../../content/public/_keepstuff/thumbnails.js";
import { latestOf, targetOf } from "../library.ts";
import { useMaintenance, usePreview } from "../queries.ts";
import type { Shown } from "../route.ts";

/** The page of an item as a small picture, or a plain sheet while there is none. */
export function Thumbnail({ item, className }: { item: ItemSummary; className?: string }) {
  const box = useRef<HTMLSpanElement>(null);
  const [on, setOn] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [scale, setScale] = useState(0);
  const turn = useRef<ReturnType<typeof addThumbnail>>(null);
  useEffect(() => {
    if (!box.current) return;
    const element = box.current;
    turn.current = addThumbnail(element, (next) => {
      setOn(next);
      if (!next) setLoaded(false);
    });
    const watch = new ResizeObserver(() => setScale(element.clientWidth / WIDTH));
    watch.observe(element);
    return () => {
      watch.disconnect();
      turn.current?.remove();
    };
  }, []);
  const closed = useMaintenance();
  const preview = usePreview(item.id, targetOf(item, latestOf(item)), { on: on && !closed });
  const { data, isError } = preview;
  useEffect(() => {
    if (isError || closed) turn.current?.loaded();
  }, [isError, closed]);

  return (
    <span
      ref={box}
      // Nothing in there can be pressed, read out, or take the focus.
      inert
      aria-hidden
      className={cn("relative block overflow-hidden bg-background", className)}
    >
      {on && data && !closed && (
        <iframe
          ref={neverFocus}
          key={data.url}
          src={data.url}
          title="Thumbnail"
          tabIndex={-1}
          sandbox="allow-scripts"
          referrerPolicy="no-referrer"
          onLoad={() => {
            setLoaded(true);
            turn.current?.loaded();
          }}
          className="absolute top-0 left-0 max-w-none origin-top-left border-0"
          style={{ width: WIDTH, height: HEIGHT, transform: `scale(${scale})` }}
        />
      )}
      {!loaded && (
        <span className="absolute inset-0 grid place-items-center bg-muted text-muted-foreground">
          <FileText className="size-[clamp(1rem,12%,2rem)]" strokeWidth={1.5} />
        </span>
      )}
    </span>
  );
}

type PageProps = {
  item: ItemSummary;
  shown: Shown;
  title: string;
  className?: string;
  /** Shown next to other things, whose focus it may not take while it loads. */
  calm?: boolean;
  /** What to show while the page loads, or when it cannot be loaded. */
  wait: ReactNode;
  failed: (retry: () => void) => ReactNode;
};

/** A version or draft at its full size, in which everything works. */
export function Page({ item, shown, title, className, calm, wait, failed }: PageProps) {
  const { data, error, refetch } = usePreview(item.id, targetOf(item, shown), { on: true });
  const [ready, setReady] = useState("");
  if (!data) return error ? failed(refetch) : wait;
  return (
    <>
      {ready !== data.url && wait}
      <iframe
        ref={calm ? focusLater : undefined}
        key={data.url}
        src={data.url}
        title={title}
        sandbox={WORK_SANDBOX}
        referrerPolicy="no-referrer"
        onLoad={() => setReady(data.url)}
        // Not `hidden`, as some pages measure themselves while they load.
        className={cn(className, ready !== data.url && "pointer-events-none absolute opacity-0")}
      />
    </>
  );
}
