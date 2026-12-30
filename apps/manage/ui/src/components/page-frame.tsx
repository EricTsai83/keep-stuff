import { type ItemSummary, type PreviewTarget, WORK_SANDBOX } from "@keepstuff/core";
import { cn } from "cn";
import { FileText } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import {
  addThumbnail,
  calmly,
  HEIGHT,
  onTrouble,
  WIDTH,
} from "../../../../content/public/_keepstuff/thumbnails.js";
import { isUnauthorized } from "../api.ts";
import { latestOf, targetOf } from "../library.ts";
import { useMaintenance, usePreview } from "../queries.ts";
import { Button } from "./ui/button.tsx";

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
  const target = targetOf(item, latestOf(item));
  const preview = usePreview(item.id, target, { on: on && !closed });
  const { url: fresh, isError, error } = preview;
  // A new address is only for the next time. The picture that is there stays as it is.
  const name = `${target.type} ${target.number}`;
  const [held, setHeld] = useState({ name: "", url: "" });
  useEffect(() => {
    if (!on) setHeld({ name: "", url: "" });
    else if (fresh) setHeld((held) => (held.name === name ? held : { name, url: fresh }));
  }, [on, fresh, name]);
  const url = held.name === name && held.url;
  const failed = on && !url && (isError || closed);
  useEffect(() => {
    if (!failed) return;
    // Asking again only helps after signing in. The window then has the focus again, which is enough.
    if (isUnauthorized(error)) turn.current?.loaded();
    else turn.current?.failed();
  }, [failed, error]);

  const attach = useCallback(
    (frame: HTMLIFrameElement) => onTrouble(frame, () => turn.current?.failed()),
    [],
  );

  return (
    <span
      ref={box}
      // Nothing in there can be pressed, read out, or take the focus.
      inert
      aria-hidden
      className={cn("relative block overflow-hidden bg-background", className)}
    >
      {on && url && !closed && (
        <iframe
          ref={attach}
          key={url}
          src={calmly(url, true)}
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

/** A browser that takes a finger over to scroll does so at once, in ms. */
const SOON = 500;

/** Also a page in a page. */
function isInside(source: MessageEventSource | null, frame: HTMLIFrameElement) {
  let page = source as Window | null;
  while (page && page !== frame.contentWindow && page !== page.parent) page = page.parent;
  return !!page && page === frame.contentWindow;
}

type PageProps = {
  id: string;
  target: PreviewTarget;
  title: string;
  className?: string;
  /** Shown next to other things, whose focus it may not take while it loads. */
  calm?: boolean;
  /** Somebody went in there, or only seemed to. */
  onUse?: (isUsed: boolean) => void;
  /** After it was loaded again, which leaves the focus nowhere. Otherwise the page gets it. */
  onRenew?: () => void;
  /** What to show while the page loads, or when it cannot be loaded. */
  wait: ReactNode;
  /** There is something newer already, and what is shown may not exist any more. */
  isOld?: boolean;
  failed: (error: Error, retry: () => void) => ReactNode;
};

/**
 * A version or draft at its full size, in which everything works. Its address expires, but loading
 * it again would throw away what somebody did in there. So the page stays until they say so.
 */
export function Page({
  id,
  target,
  title,
  className,
  calm,
  onUse,
  onRenew,
  wait,
  isOld,
  failed,
}: PageProps) {
  const { url, error, refetch } = usePreview(id, target, { on: true });
  const name = `${id} ${target.type} ${target.number}`;
  const [held, setHeld] = useState({ name: "", url: "" });
  const [ready, setReady] = useState("");
  const frame = useRef<HTMLIFrameElement>(null);
  /** Somebody was in there. */
  const used = useRef("");
  /** Only by the finger that is down now, which may turn out to scroll past. */
  const isFirst = useRef(false);
  const use = (isUsed: boolean) => {
    const src = frame.current?.getAttribute("src") ?? "";
    isFirst.current = isUsed && used.current !== src;
    used.current = isUsed ? src : "";
    onUse?.(isUsed);
  };
  const using = useRef(use);
  useEffect(() => {
    using.current = use;
  });
  /** The keyboard is in there. A page without fields would not show it, nor `:focus-visible`. */
  const [marked, setMarked] = useState(false);
  useEffect(() => {
    const listening = new AbortController();
    const { signal } = listening;
    let tabbed = false;
    const see = (event: Event) => {
      tabbed = event instanceof KeyboardEvent && event.key === "Tab";
    };
    addEventListener("keydown", see, { capture: true, signal });
    addEventListener("pointerdown", see, { capture: true, signal });
    // The Tab key led somewhere else. A press in the frame, which nobody hears out here, may follow.
    const land = ({ target }: Event) => {
      if (target !== frame.current) tabbed = false;
    };
    addEventListener("focusin", land, { signal });
    addEventListener("focus", () => setMarked(false), { signal });
    const look = () =>
      // Only then does the browser say where the focus went.
      setTimeout(() => {
        const element = frame.current;
        if (!element || document.activeElement !== element) return;
        using.current(true);
        isFirst.current = false;
        setMarked(tabbed);
        tabbed = false;
      });
    addEventListener("blur", look, { signal });
    // A finger on the page that scrolls what is around it. The two are heard of in any order.
    let taken = Number.NEGATIVE_INFINITY;
    let scrolled = Number.NEGATIVE_INFINITY;
    const begin = () => {
      taken = scrolled = Number.NEGATIVE_INFINITY;
    };
    // Another finger out here scrolls for itself.
    addEventListener("pointerdown", begin, { capture: true, signal });
    const pass = () => {
      if (isFirst.current && Math.abs(taken - scrolled) < SOON) using.current(false);
    };
    const scroll = ({ target }: Event) => {
      if (!(target instanceof Node) || !target.contains(frame.current)) return;
      scrolled = performance.now();
      pass();
    };
    addEventListener("scroll", scroll, { capture: true, passive: true, signal });
    // Some pages keep a press to themselves, and the focus then stays out here. See calm.ts.
    const press = ({ source, data }: MessageEvent) => {
      const element = frame.current;
      if (!element || !isInside(source, element)) return;
      if (data === "keepstuff:pressed") {
        begin();
        using.current(true);
      }
      if (data === "keepstuff:taken") {
        taken = performance.now();
        pass();
      }
      if (data === "keepstuff:passed" && isFirst.current) using.current(false);
    };
    addEventListener("message", press, { signal });
    return () => listening.abort();
  }, []);
  const isOther = held.name !== name;
  const isLate = !isOther && !!url && url !== held.url;
  const renew = () => url && setHeld({ name, url });
  // biome-ignore lint/correctness/useExhaustiveDependencies: only when there is another address.
  useEffect(() => {
    if (isOther || (calm && isLate && used.current !== frame.current?.getAttribute("src"))) renew();
  }, [name, url]);

  // What had the focus was the button that asked for this, or the page before.
  const first = useRef("");
  const land = () => {
    if (calm || first.current === held.url) return;
    if (document.activeElement === document.body) frame.current?.focus();
  };
  // Not before it can be seen.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only when there is another page.
  useEffect(() => {
    first.current ||= held.url;
    if (ready === held.url) land();
  }, [held.url, ready]);

  if (isOther) return !url && error ? failed(error, refetch) : wait;
  return (
    <>
      {isLate && !isOld && (
        <Bar text="This page has been open for a while, so its links may not work any more.">
          <Button
            size="sm"
            onClick={() => {
              renew();
              onRenew?.();
            }}
          >
            Load it again
          </Button>
        </Bar>
      )}
      {ready !== held.url && wait}
      <iframe
        ref={frame}
        key={held.url}
        src={calm ? calmly(held.url) : held.url}
        title={title}
        sandbox={WORK_SANDBOX}
        referrerPolicy="no-referrer"
        onLoad={() => setReady(held.url)}
        // Nobody should type where they cannot see it.
        inert={ready !== held.url}
        // Not `hidden`, as some pages measure themselves while they load.
        className={cn(
          className,
          // Next to other things it has to show where the keyboard is.
          calm && marked && "outline-2 -outline-offset-2 outline-ring",
          ready !== held.url && "pointer-events-none absolute opacity-0",
        )}
      />
    </>
  );
}

/** Something about the page below, and what can be done about it. */
export function Bar({ text, children }: { text: string; children: ReactNode }) {
  return (
    <div
      role="status"
      className="flex shrink-0 flex-wrap items-center gap-x-3 border-b bg-accent px-4 py-1.5"
    >
      <p className="flex-1 basis-36">{text}</p>
      <span className="ml-auto">{children}</span>
    </div>
  );
}
