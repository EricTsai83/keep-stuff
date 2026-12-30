// A page in a frame can take the focus while it loads, also from somebody who is typing in a
// search field next to it. This gives it back. The public list and the management UI both use it.

/**
 * The frames that may not take it, and whether that is still so.
 * @type {Map<HTMLIFrameElement, () => boolean>}
 */
const guarded = new Map();
/** @type {HTMLElement | null} */
let last = null;
/** Tab was pressed, and has not led to anything on this page. So it led into a frame. */
let isLeaving = false;
let pressedAt = Number.NEGATIVE_INFINITY;

const listen = { capture: true };
addEventListener(
  "focusin",
  ({ target }) => {
    if (!(target instanceof HTMLElement) || target instanceof HTMLIFrameElement) return;
    last = target;
    isLeaving = false;
  },
  listen,
);
addEventListener(
  "pointerdown",
  ({ target }) => {
    // Until something else has it, unless it was pressed itself and just keeps it.
    if (!(target instanceof Node && last?.contains(target))) last = null;
    isLeaving = false;
  },
  listen,
);
addEventListener(
  "keydown",
  ({ key }) => {
    isLeaving = key === "Tab";
    pressedAt = performance.now();
  },
  listen,
);
const CHECK_MS = 10;
const CHECKS = 15;
let timer = 0;

/** Something else took the focus. It may take a moment until the browser says what that is. */
function watch(left = CHECKS) {
  timer = setTimeout(
    () => {
      if (isTaken()) {
        if (last?.isConnected) last.focus({ preventScroll: true });
        else if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      }
      if (left > 0) watch(left - 1);
    },
    left === CHECKS ? 0 : CHECK_MS,
  );
}
addEventListener("blur", () => {
  clearTimeout(timer);
  watch();
});

function isTaken() {
  const now = document.activeElement;
  if (now instanceof HTMLIFrameElement) return !!guarded.get(now)?.();
  // Firefox gives it to nobody after a page took it in a frame that cannot have it. If it had gone
  // to another window, this one would not have it any more.
  return now === document.body && !!last?.isConnected && !isLeaving && document.hasFocus();
}

/** @param {HTMLIFrameElement} frame */
function guard(frame, isGuarded = () => true) {
  guarded.set(frame, isGuarded);
  return () => {
    guarded.delete(frame);
  };
}

/**
 * For a page that is only looked at.
 * @param {HTMLIFrameElement} frame
 */
export const neverFocus = (frame) => guard(frame);

const PATIENCE_MS = 1000;
/** Somebody who stops for a moment is still typing. */
const TYPING_MS = 5000;
/** From the keys to the mouse, for somebody who left the pointer on the page. */
const REACH_MS = 1000;

/**
 * For a page that people work with: it may have the focus once it is there, or when they go there
 * themselves. While somebody is typing, a page that takes it later has to give it back as well.
 * @param {HTMLIFrameElement} frame
 */
export function focusLater(frame) {
  let until = Number.POSITIVE_INFINITY;
  frame.addEventListener("load", () => {
    until = performance.now() + PATIENCE_MS;
  });
  let enteredAt = Number.NEGATIVE_INFINITY;
  frame.addEventListener("pointerenter", () => {
    enteredAt = performance.now();
  });
  return guard(frame, () => {
    const now = performance.now();
    const quiet = now - pressedAt;
    const isTyping = last instanceof HTMLInputElement && quiet < TYPING_MS;
    // The pointer may also just have been left there. A press in the frame is not told outside.
    const isPointing = frame.matches(":hover") && (enteredAt > pressedAt || quiet > REACH_MS);
    return (now < until || isTyping) && !isLeaving && !isPointing;
  });
}
