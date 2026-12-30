// A page in a frame can take the focus while it loads, also from somebody who is typing in a
// search field next to it. This gives it back. The public list and the management UI both use it.

/**
 * The frames that may not take it, and whether that is still so.
 * @type {Map<HTMLIFrameElement, () => boolean>}
 */
const guarded = new Map();
/** @type {HTMLElement | null} */
let last = null;
let pressed = "";

const listen = { capture: true };
addEventListener(
  "focusin",
  ({ target }) => {
    if (target instanceof HTMLElement && !(target instanceof HTMLIFrameElement)) last = target;
  },
  listen,
);
addEventListener(
  "pointerdown",
  () => {
    last = null; // Until something else has it.
    pressed = "";
  },
  listen,
);
addEventListener(
  "keydown",
  ({ key }) => {
    pressed = key;
  },
  listen,
);
addEventListener("blur", () =>
  setTimeout(() => {
    const frame = document.activeElement;
    if (!(frame instanceof HTMLIFrameElement) || !guarded.get(frame)?.()) return;
    if (last?.isConnected) last.focus({ preventScroll: true });
    else frame.blur();
  }),
);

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

/**
 * For a page that people work with: it may have the focus once it is there, or when they go there
 * themselves.
 * @param {HTMLIFrameElement} frame
 */
export function focusLater(frame) {
  let until = Number.POSITIVE_INFINITY;
  frame.addEventListener("load", () => {
    until = performance.now() + PATIENCE_MS;
  });
  return guard(
    frame,
    () => performance.now() < until && pressed !== "Tab" && !frame.matches(":hover"),
  );
}
