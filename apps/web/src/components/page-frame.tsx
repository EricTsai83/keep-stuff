import { type ItemSummary, type PreviewTarget, WORK_SANDBOX } from "@keepstuff/core";
import { cn } from "cn";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { isUnauthorized } from "../api.ts";
import { latestOf, targetOf } from "../library.ts";
import { refresh, renewPreview, useMaintenance, usePreview } from "../queries.ts";
import { calmly, onTrouble } from "../thumbnails.ts";
import { Frame, Picture, Sheet, type Turn, useTurn } from "./picture.tsx";

const learned = new WeakSet<HTMLIFrameElement>();
/** What replaced the draft in a frame. Only once, as the page in there can say so all the time. */
function learnOnce(frame: HTMLIFrameElement) {
  if (learned.has(frame)) return;
  learned.add(frame);
  refresh();
}

type ThumbnailProps = { item: ItemSummary; hasTray?: boolean; className?: string };

/** The latest of an item as a small picture. */
export function Thumbnail({ item, hasTray, className }: ThumbnailProps) {
  const { box, turn, on } = useTurn();
  return (
    <Picture {...{ box, hasTray, className }}>
      {on && <PreviewPicture {...{ box, turn, item }} />}
    </Picture>
  );
}

/** Only the few pictures with a turn need a query and a watch for maintenance. */
function PreviewPicture({ box, turn, item }: Turn & { item: ItemSummary }) {
  const closed = useMaintenance();
  const target = targetOf(item, latestOf(item));
  const preview = usePreview(item.id, target, { on: !closed });
  const { url: fresh, isError, error } = preview;
  // A new address is only for the next time. The picture that is there stays as it is.
  const name = `${target.type} ${target.number}`;
  const [held, setHeld] = useState({ name: "", url: "" });
  useEffect(() => {
    if (fresh) setHeld((held) => (held.name === name ? held : { name, url: fresh }));
  }, [fresh, name]);
  const url = held.name === name && held.url;
  const failed = !url && (isError || closed);
  useEffect(() => {
    if (!failed) return;
    // Asking again only helps after signing in. The window then has the focus again, which is enough.
    if (isUnauthorized(error)) turn.current?.loaded();
    else turn.current?.failed();
  }, [failed, error, turn]);
  return !closed && url ? (
    <Frame key={url} {...{ box, turn, url }} onReplaced={learnOnce} />
  ) : (
    <Sheet />
  );
}

/** Whoever asked for a page may go on working, so it must not take its place much later. */
export const RENEW_LIMIT_MS = 10_000;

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
  /** From now on it can be seen. On a phone it may load behind the list. */
  onShow?: () => void;
  /** Somebody pressed something in there. */
  onPress?: () => void;
  /** Its address has expired, and how to load it again. */
  onLate?: (renew: (() => void) | null) => void;
  /** What to show while the page loads, or when it cannot be loaded. */
  wait: ReactNode;
  failed: (error: Error, retry: () => void) => ReactNode;
};

/**
 * A version or draft at its full size, in which everything works. Its address expires, but loading
 * it again would throw away what somebody did in there, and the place where they were reading. So the
 * page stays until they say so.
 */
export function Page({
  id,
  target,
  title,
  className,
  calm,
  onShow,
  onPress,
  onLate,
  wait,
  failed,
}: PageProps) {
  const { url, last, error, refetch } = usePreview(id, target, { on: true });
  const name = `${id} ${target.type} ${target.number}`;
  const [held, setHeld] = useState({ name: "", url: "" });
  const [ready, setReady] = useState("");
  /** Could be seen, so it stays. */
  const [seen, setSeen] = useState("");
  const frame = useRef<HTMLIFrameElement>(null);
  const pressed = useRef(onPress);
  useEffect(() => {
    pressed.current = onPress;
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
        if (!frame.current || document.activeElement !== frame.current) return;
        setMarked(tabbed);
        tabbed = false;
      });
    addEventListener("blur", look, { signal });
    // Some pages keep a press to themselves, and the focus then stays out here. See calm.ts.
    const press = ({ source, data }: MessageEvent) => {
      if (data !== "keepstuff:pressed" || !frame.current) return;
      if (isInside(source, frame.current)) pressed.current?.();
    };
    addEventListener("message", press, { signal });
    return () => listening.abort();
  }, []);
  // It may have been replaced since its address was made, and there is a newer one to offer instead.
  const attach = useCallback((element: HTMLIFrameElement) => {
    frame.current = element;
    const stop = onTrouble(element, (isReplaced) => isReplaced && learnOnce(element));
    return () => {
      stop();
      frame.current = null;
    };
  }, []);
  const isOther = held.name !== name;
  // Also while the next address is on its way, so that what offers it does not come and go.
  const isLate = !isOther && !!last && last !== held.url && seen === held.url;
  const asking = useRef<AbortController>(null);
  const renew = async () => {
    if (asking.current) return;
    const now = new AbortController();
    asking.current = now;
    const timer = setTimeout(() => now.abort(), RENEW_LIMIT_MS);
    try {
      const url = await renewPreview(id, target, now.signal);
      if (asking.current === now) setHeld({ name, url });
    } catch {
      if (asking.current !== now) return;
      toast.error("The page couldn’t be loaded. Try again.");
      // There may be something newer to offer instead.
      refresh();
    } finally {
      clearTimeout(timer);
      if (asking.current === now) asking.current = null;
    }
  };
  // It was about the page that was there then, also if the same one is opened again.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only when there is another page.
  useEffect(
    () => () => {
      asking.current?.abort();
      asking.current = null;
    },
    [held],
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: only when there is another address.
  useEffect(() => onLate?.(isLate ? renew : null), [isLate, last]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: only when there is another address.
  useEffect(() => {
    if (isOther) {
      // The frame is gone, so nothing is left of what it was, also if somebody comes back.
      setHeld(url ? { name, url } : { name: "", url: "" });
      setReady("");
      setSeen("");
    } else if (url && seen !== held.url) setHeld({ name, url });
  }, [name, url]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: only when there is another page.
  useEffect(() => {
    // Also while another address is on its way, as somebody may begin to type before it is there.
    if (!frame.current || ready !== held.url) return;
    const watch = new ResizeObserver(([entry]) => {
      if (!entry?.contentRect.width) return;
      watch.disconnect();
      setSeen(held.url);
      onShow?.();
    });
    watch.observe(frame.current);
    return () => watch.disconnect();
  }, [held.url, ready]);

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
      {ready !== held.url && wait}
      <iframe
        ref={attach}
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
