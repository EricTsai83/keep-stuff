import { useEffect } from "react";

/** How much fades at an edge, in pixels. Less in a low box, which has to show something as well. */
const MOST = 32;

function measure(box: HTMLElement) {
  const scrolls =
    box === document.documentElement || /auto|scroll/.test(getComputedStyle(box).overflowY);
  const { scrollTop, scrollHeight, clientHeight } = box;
  const fade = (beyond: number) =>
    `${scrolls && beyond > 1 ? Math.min(beyond, MOST, clientHeight / 8) : 0}px`;
  box.style.setProperty("--fade-top", fade(scrollTop));
  box.style.setProperty("--fade-bottom", fade(scrollHeight - clientHeight - scrollTop));
}

/**
 * Says how far the window and everything marked with `data-fades` go on above and below, for the
 * fades in styles.css that are there instead of scroll bars. Styles alone could follow the scrolling,
 * but browsers keep the last fade once there is nothing left to scroll.
 */
export function useFades() {
  useEffect(() => {
    const root = document.documentElement;
    const boxes = () => [root, ...document.querySelectorAll<HTMLElement>("[data-fades]")];
    const sizes = new ResizeObserver(() => boxes().forEach(measure));
    const look = () => {
      for (const box of boxes()) {
        // Those that are watched already stay as they are.
        sizes.observe(box);
        for (const part of box.children) sizes.observe(part);
        measure(box);
      }
    };
    let frame = 0;
    const changes = new MutationObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(look);
    });
    changes.observe(document.body, { childList: true, subtree: true });
    const follow = ({ target }: Event) => {
      if (target === document) measure(root);
      else if (target instanceof HTMLElement && target.matches("[data-fades]")) measure(target);
    };
    addEventListener("scroll", follow, { capture: true, passive: true });
    look();
    return () => {
      cancelAnimationFrame(frame);
      changes.disconnect();
      sizes.disconnect();
      removeEventListener("scroll", follow, { capture: true });
    };
  }, []);
}
