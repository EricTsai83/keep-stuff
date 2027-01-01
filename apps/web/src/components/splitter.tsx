import {
  type KeyboardEvent,
  type PointerEvent,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

type Props = {
  /** What is divided. Its styles read `--split`, and say how narrow either side may get. */
  box: RefObject<HTMLElement | null>;
  /** On the left of it. */
  start: RefObject<HTMLElement | null>;
  /** Which side keeps its width when the window gets another one. */
  keeps: "start" | "end";
  /** Gets the width of that side in rem, so that it grows with the text. Null is as in the beginning. */
  onChange: (width: number | null) => void;
  /** The start takes no room. The styles do that for a box with `data-folded`. */
  isFolded: boolean;
  /** Left out where there would be nothing to see instead. */
  onFold?: ((isFolded: boolean) => void) | undefined;
  label: string;
};

/** How far one press of an arrow goes, in rem. */
const STEP = 1;
/** Further than any side can go. The styles then stop it where it has to. */
const FAR = 999;
/** Dragged to where less than this is left of the start, in rem, it folds. */
const FOLD = 8;

const remOf = () => Number.parseFloat(getComputedStyle(document.documentElement).fontSize);

/** The line between two sides, which can be moved. */
export function Splitter({ box, start, keeps, onChange, isFolded, onFold, label }: Props) {
  /** How much the start has, in percent. */
  const [share, setShare] = useState(50);
  useEffect(() => {
    const all = box.current;
    const own = start.current;
    if (!all || !own) return;
    const watch = new ResizeObserver(() => {
      if (all.offsetWidth) setShare(Math.round((own.offsetWidth / all.offsetWidth) * 100));
    });
    watch.observe(all);
    watch.observe(own);
    return () => watch.disconnect();
  }, [box, start]);

  /** Something else may fold or unfold it while the line is dragged. */
  const rendered = useRef(isFolded);
  useLayoutEffect(() => {
    rendered.current = isFolded;
  }, [isFolded]);

  /** As wide as it is on the screen, whatever was asked for. */
  const width = () => {
    const first = start.current?.getBoundingClientRect().width ?? 0;
    const all = box.current?.getBoundingClientRect().width ?? 0;
    return (keeps === "start" ? first : all - first) / remOf();
  };
  /** Right in the styles, as the whole library would be too much to go through for each step. */
  const show = (next: number) => box.current?.style.setProperty("--split", `${next}rem`);
  const keep = () => {
    const now = width();
    show(now);
    onChange(now);
  };

  const drag = (event: PointerEvent<HTMLElement>) => {
    const all = box.current;
    if (event.button !== 0 || !all) return;
    const line = event.currentTarget;
    const { pointerId, clientX: from } = event;
    const before = width();
    const split = all.style.getPropertyValue("--split");
    const rem = remOf();
    const edge = all.getBoundingClientRect().left;
    let isMoved = false;
    line.setPointerCapture(pointerId);
    const move = ({ clientX }: globalThis.PointerEvent) => {
      if (!isMoved && Math.abs(clientX - from) < 3) return;
      isMoved = true;
      // A page in a frame would otherwise take the pointer.
      all.dataset.splitting = "";
      // The line stays, or nothing would follow the pointer back.
      if (onFold) all.toggleAttribute("data-folded", (clientX - edge) / rem < FOLD);
      show(before + ((clientX - from) * (keeps === "start" ? 1 : -1)) / rem);
    };
    const stop = () => {
      line.removeEventListener("pointermove", move);
      line.removeEventListener("lostpointercapture", stop);
      removeEventListener("keydown", stop, true);
      delete all.dataset.splitting;
      if (!isMoved) return;
      const folds = all.hasAttribute("data-folded");
      // Back to the width it had, for when it is unfolded.
      if (folds) all.style.setProperty("--split", split);
      else keep();
      // From here on it is as it is rendered.
      all.toggleAttribute("data-folded", rendered.current);
      if (folds !== rendered.current) onFold?.(folds);
    };
    line.addEventListener("pointermove", move);
    // Also when it is let go or taken away.
    line.addEventListener("lostpointercapture", stop);
    // A key may lead into the start, which then has to stay as the key leaves it.
    addEventListener("keydown", stop, true);
  };

  const press = (event: KeyboardEvent) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    if (isFolded) {
      if (!["ArrowRight", "End", "Enter"].includes(event.key)) return;
      event.preventDefault();
      return onFold?.(false);
    }
    const right = keeps === "start" ? 1 : -1;
    const next = {
      ArrowLeft: width() - STEP * right,
      ArrowRight: width() + STEP * right,
      Home: keeps === "start" ? 0 : FAR,
      End: keeps === "start" ? FAR : 0,
    }[event.key];
    if (event.key === "Enter") reset();
    else if (next === undefined) return;
    else {
      show(next);
      keep();
    }
    event.preventDefault();
  };
  const reset = () => {
    box.current?.style.removeProperty("--split");
    onChange(null);
  };

  return (
    // biome-ignore lint/a11y/useSemanticElements: an <hr> cannot be moved.
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuenow={share}
      tabIndex={0}
      title={
        isFolded ? "Drag or double-click to show" : "Drag to resize or hide, double-click to reset"
      }
      onPointerDown={drag}
      onDoubleClick={() => (isFolded ? onFold?.(false) : reset())}
      onKeyDown={press}
      // Wider than the line that is seen, and mostly on its right, where no scrollbar is.
      className="absolute inset-y-0 -left-0.5 z-20 w-2 cursor-col-resize touch-none outline-none pointer-coarse:-left-2 pointer-coarse:w-5 before:absolute before:inset-y-0 before:left-0.5 before:w-0.5 before:transition-colors hover:before:bg-brand hover:before:delay-100 focus-visible:before:bg-ring pointer-coarse:before:left-2 in-data-splitting:before:bg-brand"
    />
  );
}
