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
const count = (/** @type {Thumbnail["state"]} */ state) =>
  [...all].filter((one) => one.state === state).length;

function plan() {
  makeRoom();
  for (const one of all) {
    if (count("loading") >= AT_ONCE || count("loading") + count("ready") >= limit()) break;
    if (!one.visible || one.state !== "waiting") continue;
    one.state = "loading";
    one.show(true);
    setTimeout(() => finish(one), PATIENCE_MS);
  }
  makeRoom();
}

function makeRoom() {
  for (const one of all) {
    if (count("loading") + count("ready") <= most()) break;
    if (one.visible || one.state === "waiting" || one.state === "failed") continue;
    one.state = "waiting";
    one.show(false);
  }
}

/** Without a page to show, somebody else can have its turn. It gets another one later. */
const RETRY_MS = 15_000;

/** @param {Thumbnail} one */
function fail(one) {
  one.state = "failed";
  one.show(false);
  plan();
  setTimeout(() => {
    if (one.state !== "failed") return;
    one.state = "waiting";
    plan();
  }, RETRY_MS);
}

/** @param {Thumbnail} one */
function finish(one) {
  if (one.state !== "loading") return;
  one.state = "ready";
  plan();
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
  const watch = new IntersectionObserver((entries) => {
    one.visible = entries.at(-1)?.isIntersecting ?? false;
    if (one.visible) {
      all.delete(one);
      all.add(one);
    }
    plan();
  });
  watch.observe(element);
  return {
    loaded: () => finish(one),
    failed: () => fail(one),
    remove: () => {
      watch.disconnect();
      all.delete(one);
      plan();
    },
  };
}
