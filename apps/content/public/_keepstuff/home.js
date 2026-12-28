import { localizeTimes } from "./time.js";

localizeTimes();

const search = /** @type {HTMLInputElement} */ (document.getElementById("search"));
const count = /** @type {HTMLElement} */ (document.getElementById("count"));
const items = [...document.querySelectorAll("#items > li")].map((element) => ({
  element: /** @type {HTMLElement} */ (element),
  text: (element.textContent ?? "").toLowerCase(),
}));

function filter() {
  const terms = search.value.toLowerCase().split(/\s+/).filter(Boolean);
  let shown = 0;
  for (const { element, text } of items) {
    element.hidden = !terms.every((term) => text.includes(term));
    if (!element.hidden) shown++;
  }
  count.textContent = `${shown} 件作品`;
}

search.addEventListener("input", filter);
filter();
