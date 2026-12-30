/**
 * A thumbnail is the page itself, made small. That needs no pictures to be made and kept, and is
 * never out of date. But every one of them runs its own scripts, so only a few load at the same
 * moment, and those that are out of sight make room for others.
 *
 * The public list and the management UI use the same rules.
 *
 * @typedef {{
 *   visible: boolean,
 *   state: "waiting" | "loading" | "ready",
 *   show: (on: boolean) => void,
 * }} Thumbnail
 */

/** A window that most pages are made for. */
export const WIDTH = 1280;
export const HEIGHT = 800;

const NARROW = matchMedia("(width < 43.75rem)");
const AT_ONCE = 3;
const most = () => (NARROW.matches ? 10 : 24);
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
  for (const one of all) {
    if (count("loading") >= AT_ONCE) break;
    if (!one.visible || one.state !== "waiting") continue;
    one.state = "loading";
    one.show(true);
    setTimeout(() => finish(one), PATIENCE_MS);
  }
  for (const one of all) {
    if (count("loading") + count("ready") <= most()) break;
    if (one.visible || one.state === "waiting") continue;
    one.state = "waiting";
    one.show(false);
  }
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
    remove: () => {
      watch.disconnect();
      all.delete(one);
      plan();
    },
  };
}
