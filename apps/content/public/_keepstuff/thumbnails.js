/**
 * A thumbnail is the page itself, made small. That needs no pictures to be made and kept, and is
 * never out of date. But every one of them runs its own scripts, so only a few load at the same
 * moment, those that are out of sight make room for others, and a very large screen that shows
 * more than the limit keeps an empty sheet for the rest.
 *
 * The public list and the management UI use the same rules.
 *
 * @typedef {{
 *   visible: boolean,
 *   state: "waiting" | "loading" | "ready" | "failed",
 *   show: (on: boolean) => void,
 * }} Thumbnail
 */

/** A window that most pages are made for. */
export const WIDTH = 1280;
export const HEIGHT = 800;

/**
 * The address of a page that is shown next to other things, and cannot take the focus from them. See
 * calm.ts.
 * @param {string} url
 * @param {boolean} [isPicture] Nobody can use it there anyway.
 */
export const calmly = (url, isPicture) => {
  const { origin, pathname } = new URL(url);
  return `${origin}/${isPicture ? "still" : "calm"}${pathname}`;
};

const NARROW = matchMedia("(width < 43.75rem)");
const AT_ONCE = 3;
/** With those that are out of sight, which are there again at once on the way back. */
const most = () => (NARROW.matches ? 10 : 24);
/** With all of them in sight. */
const limit = () => (NARROW.matches ? 16 : 40);
/** A page that never finishes loading must not hold up the others. */
const PATIENCE_MS = 8000;

/**
 * The one that was seen last comes last.
 * @type {Set<Thumbnail>}
 */
const all = new Set();
/** Which one is in an element, for a single observer: a long list would otherwise need as many. */
const inside = new WeakMap();
const watch = new IntersectionObserver((entries) => {
  for (const { target, isIntersecting } of entries) {
    /** @type {Thumbnail | undefined} */
    const one = inside.get(target);
    if (!one || !all.has(one)) continue;
    one.visible = isIntersecting;
    if (!one.visible) continue;
    all.delete(one);
    all.add(one);
  }
  planSoon();
});
NARROW.addEventListener("change", () => planSoon());

let isPlanned = false;
/** Once for everything that changes at the same moment, as every plan goes through all of them. */
function planSoon() {
  if (isPlanned) return;
  isPlanned = true;
  queueMicrotask(() => {
    isPlanned = false;
    plan();
  });
}

function plan() {
  const open = [...all].filter(({ state }) => state === "loading" || state === "ready");
  let loading = open.filter(({ state }) => state === "loading").length;
  let count = open.length;
  const close = (/** @type {Thumbnail} */ one) => {
    if (one.state === "loading") loading--;
    count--;
    one.state = "waiting";
    one.show(false);
  };
  for (const one of open) {
    if (count <= most()) break;
    if (!one.visible) close(one);
  }
  // The window became smaller, and there is less room for those in sight as well.
  for (const one of open.toReversed()) {
    if (count <= limit()) break;
    if (one.state !== "waiting") close(one);
  }
  for (const one of all) {
    if (loading >= AT_ONCE || count >= limit()) break;
    if (!one.visible || one.state !== "waiting") continue;
    // One that is out of sight makes room for it.
    const other = count >= most() && open.find((each) => !each.visible && each.state !== "waiting");
    if (other) close(other);
    one.state = "loading";
    one.show(true);
    loading++;
    count++;
    setTimeout(() => finish(one), PATIENCE_MS);
  }
}

/** Without a page to show, somebody else can have its turn. It gets another one later. */
const RETRY_MS = 15_000;

/** @param {Thumbnail} one */
function fail(one) {
  if (one.state !== "loading" && one.state !== "ready") return;
  one.state = "failed";
  one.show(false);
  planSoon();
  setTimeout(() => {
    if (one.state !== "failed") return;
    one.state = "waiting";
    planSoon();
  }, RETRY_MS);
}

/** @param {Thumbnail} one */
function finish(one) {
  if (one.state !== "loading") return;
  one.state = "ready";
  planSoon();
}

/**
 * `show` says when the page may load, and when it has to go again.
 * @param {Element} element
 * @param {(on: boolean) => void} show
 */
export function addThumbnail(element, show) {
  /** @type {Thumbnail} */
  const one = { visible: false, state: "waiting", show };
  all.add(one);
  inside.set(element, one);
  watch.observe(element);
  return {
    loaded: () => finish(one),
    failed: () => fail(one),
    remove: () => {
      watch.unobserve(element);
      all.delete(one);
      planSoon();
    },
  };
}

/**
 * Nobody outside can tell a page from an answer that there is none right now, or that a draft was
 * replaced, so that answer says so itself. See later.js and replaced.js.
 * @param {HTMLIFrameElement} frame
 * @param {(isReplaced: boolean) => void} act
 */
export function onTrouble(frame, act) {
  const listen = (/** @type {MessageEvent} */ { source, data }) => {
    if (source !== frame.contentWindow) return;
    if (data === "keepstuff:later" || data === "keepstuff:replaced")
      act(data === "keepstuff:replaced");
  };
  addEventListener("message", listen);
  return () => removeEventListener("message", listen);
}
