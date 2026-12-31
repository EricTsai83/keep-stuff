import { type RefObject, useLayoutEffect, useRef } from "react";

/** What an element scrolls in. */
export function scrollerOf(element: HTMLElement) {
  let box = element.parentElement;
  while (box && !/auto|scroll/.test(getComputedStyle(box).overflowY)) box = box.parentElement;
  return box;
}

/** Whether the last thing that was used here is a mouse or a finger. */
let pressed = false;
addEventListener("pointerdown", () => (pressed = true), true);
addEventListener("keydown", () => (pressed = false), true);

/**
 * Gives something the focus where it is. A link that is pressed does not get the focus in Safari,
 * which then takes this for the keyboard's and draws a line around what nobody chose.
 */
export function focusInPlace(element: HTMLElement) {
  element.focus({ preventScroll: true, focusVisible: pressed ? false : undefined });
}

/** Gives something the focus, and only moves the page if it could not be seen otherwise. */
export function land(element: HTMLElement | null | undefined, focus = true) {
  if (!element) return;
  if (focus) focusInPlace(element);
  const box = scrollerOf(element);
  if (!box) return;
  const { top, bottom } = box.getBoundingClientRect();
  const own = element.getBoundingClientRect();
  const middle = (own.top + own.bottom) / 2;
  if (middle < top || middle > bottom) element.scrollIntoView({ block: "nearest" });
}

/** The same, for a page that is where it was left: that is what somebody comes back to. */
export function landWhereLeft(element: HTMLElement) {
  let box = element.parentElement;
  while (box && box.scrollTop === 0) box = box.parentElement;
  if (box) focusInPlace(element);
  else land(element);
}

const places = new Map<string, { of: string; top: number }>();

/**
 * Keeps a scroll position while another page is shown. `of` says what is scrolled, so that something
 * else in the same box starts at the top.
 */
export function usePlace(box: RefObject<HTMLElement | null>, slot: string, of = "") {
  /** Whether there was a position to go back to. */
  const restored = useRef(false);
  useLayoutEffect(() => {
    const element = box.current;
    if (!element) return;
    const place = places.get(slot);
    restored.current = place?.of === of;
    if (place?.of === of) element.scrollTop = place.top;
    const save = () => places.set(slot, { of, top: element.scrollTop });
    element.addEventListener("scroll", save);
    return () => element.removeEventListener("scroll", save);
  }, [box, slot, of]);
  return restored;
}
