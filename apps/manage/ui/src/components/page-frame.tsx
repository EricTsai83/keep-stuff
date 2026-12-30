import { type ItemSummary, type PreviewTarget, WORK_SANDBOX } from "@keepstuff/core";
import { cn } from "cn";
import { FileText } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { focusLater, neverFocus } from "../../../../content/public/_keepstuff/focus.js";
import {
  addThumbnail,
  HEIGHT,
  onTrouble,
  WIDTH,
} from "../../../../content/public/_keepstuff/thumbnails.js";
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
  const { url: fresh, isError } = preview;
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
    if (failed) turn.current?.failed();
  }, [failed]);

  const attach = useCallback((frame: HTMLIFrameElement) => {
    const calm = neverFocus(frame);
    const hear = onTrouble(frame, () => turn.current?.failed());
    return () => {
      calm();
      hear();
    };
  }, []);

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
          src={url}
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
  id: string;
  target: PreviewTarget;
  title: string;
  className?: string;
  /** Shown next to other things, whose focus it may not take while it loads. */
  calm?: boolean;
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
export function Page({ id, target, title, className, calm, wait, isOld, failed }: PageProps) {
  const { url, error, refetch } = usePreview(id, target, { on: true });
  const name = `${id} ${target.type} ${target.number}`;
  const [held, setHeld] = useState({ name: "", url: "" });
  const [ready, setReady] = useState("");
  const frame = useRef<HTMLIFrameElement>(null);
  /** Somebody was in there. */
  const used = useRef("");
  useEffect(() => {
    const look = () =>
      // A moment later, as a page that took the focus by itself has to give it back.
      setTimeout(() => {
        const element = frame.current;
        if (element && document.activeElement === element)
          used.current = element.getAttribute("src") ?? "";
      }, 50);
    addEventListener("blur", look);
    return () => removeEventListener("blur", look);
  }, []);
  const attach = useCallback(
    (element: HTMLIFrameElement) => {
      frame.current = element;
      const release = calm ? focusLater(element) : null;
      return () => {
        frame.current = null;
        release?.();
      };
    },
    [calm],
  );
  const isOther = held.name !== name;
  const isLate = !isOther && !!url && url !== held.url;
  const renew = () => url && setHeld({ name, url });
  // biome-ignore lint/correctness/useExhaustiveDependencies: only when there is another address.
  useEffect(() => {
    if (isOther || (calm && isLate && used.current !== held.url)) renew();
  }, [name, url]);

  if (isOther) return !url && error ? failed(error, refetch) : wait;
  return (
    <>
      {isLate && !isOld && (
        <Bar text="This page has been open for a while, so its links may not work any more.">
          <Button size="sm" onClick={renew}>
            Load it again
          </Button>
        </Bar>
      )}
      {ready !== held.url && wait}
      <iframe
        ref={attach}
        key={held.url}
        src={held.url}
        title={title}
        sandbox={WORK_SANDBOX}
        referrerPolicy="no-referrer"
        onLoad={() => setReady(held.url)}
        // Not `hidden`, as some pages measure themselves while they load.
        className={cn(className, ready !== held.url && "pointer-events-none absolute opacity-0")}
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
