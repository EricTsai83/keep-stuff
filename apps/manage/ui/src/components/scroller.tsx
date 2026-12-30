import { cn } from "cn";
import { type ReactNode, useEffect, useState } from "react";

type Props = {
  /** Set where nothing inside can take the focus, so that the keyboard reaches all of it. */
  label?: string;
  className?: string;
  /** Whether it has to scroll. */
  onLong?: (long: boolean) => void;
  /** Where there is hardly any room, the dialog scrolls as a whole instead. */
  whole?: boolean;
  children: ReactNode;
};

/** Brings the line in use back into view. */
function reveal(box: HTMLElement) {
  const line = document.activeElement?.closest("[data-slot=field]");
  if (line && box.contains(line)) line.scrollIntoView({ block: "nearest" });
}

/** The part of a dialog that scrolls on a low screen. A line and a fade show that it goes on. */
export function Scroller({ label, className, onLong, whole, children }: Props) {
  const [box, setBox] = useState<HTMLDivElement | null>(null);
  const [long, setLong] = useState(false);
  const [more, setMore] = useState(false);
  useEffect(() => {
    if (!box) return;
    let height = 0;
    const measure = () => {
      const rest = box.scrollHeight - box.clientHeight;
      setLong(rest > 1);
      setMore(rest - box.scrollTop > 1);
      onLong?.(rest > 1);
      // What stands below may have grown over what is being used.
      if (height !== box.clientHeight) requestAnimationFrame(() => reveal(box));
      height = box.clientHeight;
    };
    const watch = new ResizeObserver(measure);
    watch.observe(box);
    for (const part of box.children) watch.observe(part);
    box.addEventListener("scroll", measure);
    return () => {
      watch.disconnect();
      box.removeEventListener("scroll", measure);
    };
  }, [box, onLong]);
  return (
    <div
      className={cn(
        "relative -m-1 flex min-h-0 flex-col",
        long && "-mx-5 border-b",
        whole && "tight:shrink-0",
      )}
    >
      {/* biome-ignore lint/a11y/noStaticElementInteractions: only follows what is used inside. */}
      <div
        ref={setBox}
        // The whole line that the keyboard is on, with its label and what it says below.
        onFocus={({ target }) => {
          const line = target.closest("[data-slot=field]");
          if (line && target.matches(":focus-visible")) line.scrollIntoView({ block: "nearest" });
        }}
        {...(label && long && { tabIndex: 0, role: "group", "aria-label": label })}
        className={cn(
          "min-h-0 overflow-y-auto p-1 outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
          // Clear of the fade.
          long && "scroll-pb-10 px-5",
          className,
        )}
      >
        {children}
      </div>
      {more && (
        <span className="pointer-events-none absolute inset-x-0 bottom-0 h-8 bg-linear-to-t from-popover to-transparent" />
      )}
    </div>
  );
}
