import { useEffect } from "react";

const scrolls = (box: HTMLElement) =>
  /auto|scroll/.test(getComputedStyle(box).overflowY) && box.scrollHeight > box.clientHeight + 1;

/** What the page scrolls in at the moment: the first one marked with `data-scroll` that can. */
export const pageScroller = () =>
  [...document.querySelectorAll<HTMLElement>("[data-scroll]")].find(scrolls) ?? null;

/**
 * Pages scroll in a box inside the window. The browser only sends the keys for scrolling there once
 * something in that box has the focus, and nothing has right after loading.
 */
export function usePageKeys() {
  useEffect(() => {
    const scroll = (event: KeyboardEvent) => {
      if (event.altKey || event.ctrlKey || event.metaKey || event.defaultPrevented) return;
      const target = event.target as HTMLElement;
      if (target.closest("input, textarea, [role=combobox]")) return;
      if (document.querySelector("[role$=dialog], [role=menu], [role=listbox]")) return;
      for (let box = target.closest<HTMLElement>("[data-scroll]"); box; ) {
        if (scrolls(box)) return;
        box = box.parentElement?.closest<HTMLElement>("[data-scroll]") ?? null;
      }
      const box = pageScroller();
      if (!box) return;
      const page = box.clientHeight * 0.9;
      const by: Record<string, number> = {
        PageDown: page,
        PageUp: -page,
        End: box.scrollHeight,
        Home: -box.scrollHeight,
      };
      // These do something else on a button or a link.
      if (!target.closest("a, button, summary")) {
        by[" "] = event.shiftKey ? -page : page;
        by.ArrowDown = 40;
        by.ArrowUp = -40;
      }
      const step = by[event.key];
      if (!step) return;
      event.preventDefault();
      box.scrollBy({ top: step });
    };
    addEventListener("keydown", scroll);
    return () => removeEventListener("keydown", scroll);
  }, []);
}
