import { cn } from "cn";
import { FileText } from "lucide-react";
import { type RefObject, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { addThumbnail, calmly, HEIGHT, onTrouble, WIDTH } from "../thumbnails.ts";

/** When a picture may load its page, as only a few do so at the same moment. */
export function useTurn() {
  const box = useRef<HTMLSpanElement>(null);
  const turn = useRef<ReturnType<typeof addThumbnail>>(null);
  const [on, setOn] = useState(false);
  useEffect(() => {
    if (!box.current) return;
    turn.current = addThumbnail(box.current, setOn);
    return () => turn.current?.remove();
  }, []);
  return { box, turn, on };
}

type Turn = ReturnType<typeof useTurn>;
type Props = Pick<Turn, "box" | "turn"> & {
  /** The page, once it is its turn and the address is known. */
  url: string | null;
  /** It was the draft of an item, and there is a newer one. */
  onReplaced?: (frame: HTMLIFrameElement) => void;
  /** Where there is room for it, the page looks out from a tray like a sheet of paper. */
  hasTray?: boolean;
  className?: string;
};

/** A page made small, or a plain sheet while there is none. */
export function Picture({ box, turn, url, onReplaced, hasTray, className }: Props) {
  return (
    <span
      // Nothing in there can be pressed, read out, or take the focus.
      inert
      aria-hidden
      className={cn("relative block overflow-hidden", hasTray ? "bg-muted" : "border", className)}
    >
      {/* The same element with a tray and without, so that a page that is there does not load again. */}
      <span
        ref={box}
        className={cn(
          "absolute overflow-hidden bg-background",
          hasTray
            ? "inset-x-[7%] top-[14%] -bottom-px rounded-t-md border shadow-sm dark:border-foreground/15"
            : "inset-0",
        )}
      >
        {url ? <Frame key={url} {...{ box, turn, url, onReplaced }} /> : <Sheet />}
      </span>
    </span>
  );
}

/** Goes away slowly, so that the page does not jump out of it. */
const Sheet = ({ isOver }: { isOver?: boolean }) => (
  <span
    className={cn(
      "absolute inset-0 grid place-items-center bg-background text-muted-foreground transition-opacity duration-300",
      isOver && "opacity-0",
    )}
  >
    <FileText className="size-[clamp(1rem,12%,2rem)]" strokeWidth={1.5} />
  </span>
);

function Frame({ box, turn, url, onReplaced }: Props & { url: string }) {
  const [loaded, setLoaded] = useState(false);
  const scale = useScale(box);
  const replaced = useRef(onReplaced);
  useEffect(() => {
    replaced.current = onReplaced;
  });
  const attach = useCallback(
    (frame: HTMLIFrameElement) =>
      onTrouble(frame, (isReplaced) => {
        // By its next turn it may show the new one.
        if (isReplaced) replaced.current?.(frame);
        turn.current?.failed();
      }),
    [turn],
  );
  return (
    <>
      <iframe
        ref={attach}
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
      <Sheet isOver={loaded} />
    </>
  );
}

function useScale(box: RefObject<HTMLElement | null>) {
  const [scale, setScale] = useState(0);
  useLayoutEffect(() => {
    const element = box.current;
    if (!element) return;
    const measure = () => setScale(element.clientWidth / WIDTH);
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(element);
    return () => watch.disconnect();
  }, [box]);
  return scale;
}
