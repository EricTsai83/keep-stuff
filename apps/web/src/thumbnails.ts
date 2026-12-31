/**
 * A thumbnail is the page itself, made small. That needs no pictures to be made and kept, and is
 * never out of date. But every one of them runs its own scripts, so only a few load at the same
 * moment, those that are out of sight make room for others, and a very large screen that shows
 * more than the limit keeps an empty sheet for the rest.
 *
 * The public list and the library use the same rules.
 */
type Thumbnail = {
  visible: boolean;
  state: "waiting" | "loading" | "ready" | "failed";
  show: (on: boolean) => void;
};

/** A small window, so that a page can be read when it is made small, but not one of a phone. */
export const WIDTH = 900;
export const HEIGHT = 576;

/**
 * The address of a page that is shown next to other things, and cannot take the focus from them. See
 * calm.ts. Nobody can use a picture anyway.
 */
export const calmly = (url: string, isPicture = false) => {
  const { origin, pathname } = new URL(url);
  return `${origin}/${isPicture ? "still" : "calm"}${pathname}`;
};

const AT_ONCE = 3;
const isNarrow = () => matchMedia("(width < 43.75rem)").matches;
/** With those that are out of sight, which are there again at once on the way back. */
const most = () => (isNarrow() ? 10 : 24);
/** With all of them in sight. */
const limit = () => (isNarrow() ? 16 : 40);
/** A page that never finishes loading must not hold up the others. */
const PATIENCE_MS = 8000;

/** The one that was seen last comes last. */
const all = new Set<Thumbnail>();
/** Which one is in an element, for a single observer: a long list would otherwise need as many. */
const inside = new WeakMap<Element, Thumbnail>();
let watch: IntersectionObserver | null = null;
/** Only in a browser, and not before there is one to watch. */
function watching(): IntersectionObserver {
  if (watch) return watch;
  matchMedia("(width < 43.75rem)").addEventListener("change", planSoon);
  watch = new IntersectionObserver((entries) => {
    for (const { target, isIntersecting } of entries) {
      const one = inside.get(target);
      if (!one || !all.has(one)) continue;
      one.visible = isIntersecting;
      if (!one.visible) continue;
      all.delete(one);
      all.add(one);
    }
    planSoon();
  });
  return watch;
}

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
  const close = (one: Thumbnail) => {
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

function fail(one: Thumbnail) {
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

function finish(one: Thumbnail) {
  if (one.state !== "loading") return;
  one.state = "ready";
  planSoon();
}

/** `show` says when the page may load, and when it has to go again. */
export function addThumbnail(element: Element, show: (on: boolean) => void) {
  const one: Thumbnail = { visible: false, state: "waiting", show };
  all.add(one);
  inside.set(element, one);
  watching().observe(element);
  return {
    loaded: () => finish(one),
    failed: () => fail(one),
    remove: () => {
      watching().unobserve(element);
      all.delete(one);
      planSoon();
    },
  };
}

/**
 * Nobody outside can tell a page from an answer that there is none right now, or that a draft was
 * replaced, so that answer says so itself. See later.js and replaced.js.
 */
export function onTrouble(frame: HTMLIFrameElement, act: (isReplaced: boolean) => void) {
  const listen = ({ source, data }: MessageEvent) => {
    if (source !== frame.contentWindow) return;
    if (data === "keepstuff:later" || data === "keepstuff:replaced")
      act(data === "keepstuff:replaced");
  };
  addEventListener("message", listen);
  return () => removeEventListener("message", listen);
}
