import { useEffect } from "react";
import { toast } from "sonner";

/** Moves something out from under a message, or takes the message away. */
function clear(active: Element, move: boolean) {
  const under = () => {
    const own = active.getBoundingClientRect();
    return [...document.querySelectorAll("[data-sonner-toast]")]
      .map((message) => message.getBoundingClientRect())
      .filter(
        (box) =>
          own.left < box.right &&
          own.right > box.left &&
          own.top < box.bottom + 4 &&
          own.bottom > box.top - 4,
      )
      .map((box) => own.bottom - box.top + 12);
  };
  const most = Math.max(0, ...under());
  if (most === 0) return;
  let box = active.parentElement;
  while (box && !/auto|scroll/.test(getComputedStyle(box).overflowY)) box = box.parentElement;
  if (move) box?.scrollBy(0, most);
  if (under().length > 0) toast.dismiss();
}

/** What has the keyboard's focus, and the only button there is when a list is empty. */
function clearAll(move = true) {
  const active = document.activeElement;
  if (active?.matches(":focus-visible") && !active.closest("[data-sonner-toast]"))
    clear(active, move);
  const out = document.querySelector("[data-way-out]");
  if (out) clear(out, move);
}

/** Messages never cover what somebody is about to press. */
export function useClearFocus() {
  useEffect(() => {
    const soon = () => requestAnimationFrame(() => clearAll());
    addEventListener("focusin", soon);
    // Somebody who scrolls decides about the place, so only the message can go.
    let still: ReturnType<typeof setTimeout> | undefined;
    const scrolled = () => {
      clearTimeout(still);
      still = setTimeout(() => clearAll(false), 120);
    };
    addEventListener("scroll", scrolled, true);
    // A new message slides in first, and only then is where it stays.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const watch = new MutationObserver((changes) => {
      if (!changes.some(({ addedNodes }) => addedNodes.length > 0)) return;
      clearTimeout(timer);
      timer = setTimeout(clearAll, 450);
    });
    const messages = document.querySelector("section[aria-label^=Notifications]");
    if (messages) watch.observe(messages, { childList: true, subtree: true });
    return () => {
      removeEventListener("focusin", soon);
      removeEventListener("scroll", scrolled, true);
      clearTimeout(still);
      clearTimeout(timer);
      watch.disconnect();
    };
  }, []);
}
