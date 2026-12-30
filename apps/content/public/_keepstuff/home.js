// The public list: finds pages by their words, and shows each one as a thumbnail.
import { neverFocus } from "./focus.js";
import "./site.js";
import { addThumbnail, onTrouble, WIDTH } from "./thumbnails.js";

const byId = (/** @type {string} */ id) => /** @type {HTMLElement} */ (document.getElementById(id));

// Not there while the list is empty.
if (document.getElementById("search")) listen();
for (const box of document.querySelectorAll("[data-page]")) {
  addPicture(/** @type {HTMLElement} */ (box));
}

function listen() {
  const search = /** @type {HTMLInputElement} */ (byId("search"));
  const items = [...document.querySelectorAll("#items > li")].map((element) => {
    /** @type {HTMLElement[]} */
    const parts = [...element.querySelectorAll("[data-text]")].map(
      (part) => /** @type {HTMLElement} */ (part),
    );
    const texts = parts.map((part) => part.textContent ?? "");
    return {
      element: /** @type {HTMLElement} */ (element),
      parts: parts.map((part, i) => ({ part, text: texts[i] ?? "" })),
      text: texts.join(" ").toLowerCase(),
    };
  });

  const filter = () => {
    const query = search.value.trim();
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    let shown = 0;
    /** @type {HTMLElement[]} */
    const marked = [];
    for (const { element, parts, text } of items) {
      const isFound = words.every((word) => text.includes(word));
      element.hidden = !isFound;
      if (!isFound) continue;
      shown++;
      for (const { part, text } of parts) if (mark(part, text, words)) marked.push(part);
    }
    showWhole(marked);
    byId("count").textContent = `${shown} ${shown === 1 ? "page" : "pages"}`;
    byId("none").hidden = shown > 0;
    byId("wanted").textContent = query;
    // The back button returns to what was found.
    history.replaceState({ query: search.value }, "");
  };

  byId("find").hidden = false;
  search.value = history.state?.query ?? search.value;
  search.addEventListener("input", filter);
  search.addEventListener("keydown", (event) => {
    // Escape may also mean the characters that are being typed, as in Chinese or Japanese.
    if (event.key !== "Escape" || event.isComposing || !search.value) return;
    search.value = "";
    filter();
  });
  byId("all").addEventListener("click", () => {
    search.value = "";
    filter();
    search.focus();
  });
  filter();
}

/**
 * Shows why something was found, and says whether there is something to see.
 * @param {HTMLElement} part
 * @param {string} text
 * @param {string[]} words
 */
function mark(part, text, words) {
  const before = part.querySelector("mark") !== null;
  if (!before && words.length === 0) return false;
  part.closest("[data-clip]")?.classList.remove("whole");
  // Longer ones first, or a shorter one inside would be marked instead.
  const pattern = [...words]
    .sort((a, b) => b.length - a.length)
    .map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join("|");
  const pieces = pattern ? text.split(new RegExp(`(${pattern})`, "gi")) : [text];
  part.replaceChildren(
    ...pieces.map((piece, i) => {
      if (i % 2 === 0) return piece;
      const found = document.createElement("mark");
      found.textContent = piece;
      return found;
    }),
  );
  return pieces.length > 1;
}

/**
 * Shows all of a text that would be cut off before what was found. Measures everything before it
 * changes anything, or the browser would lay out the whole list again for every text.
 * @param {HTMLElement[]} parts
 */
function showWhole(parts) {
  const cut = parts.flatMap((part) => {
    const box = part.closest("[data-clip]");
    if (!box) return [];
    const { right, bottom } = box.getBoundingClientRect();
    const isCut = [...part.querySelectorAll("mark")].some((found) => {
      const own = found.getBoundingClientRect();
      return own.right > right + 1 || own.bottom > bottom + 2;
    });
    return isCut ? [box] : [];
  });
  for (const box of cut) box.classList.add("whole");
}

/** @param {HTMLElement} box */
function addPicture(box) {
  /** @type {HTMLIFrameElement | null} */
  let frame = null;
  const resize = () => {
    if (frame) frame.style.transform = `scale(${box.clientWidth / WIDTH})`;
  };
  /** @type {(() => void) | null} */
  let release = null;
  const turn = addThumbnail(box, (on) => {
    release?.();
    frame?.remove();
    frame = null;
    if (!on) return;
    const next = document.createElement("iframe");
    next.title = "Thumbnail";
    next.tabIndex = -1;
    next.setAttribute("sandbox", "allow-scripts");
    next.referrerPolicy = "no-referrer";
    next.addEventListener("load", () => {
      next.classList.add("ready");
      turn.loaded();
    });
    next.src = box.dataset.page ?? "";
    frame = next;
    const calm = neverFocus(next);
    const hear = onTrouble(next, () => turn.failed());
    release = () => {
      calm();
      hear();
    };
    resize();
    box.append(next);
  });
  new ResizeObserver(resize).observe(box);
}
