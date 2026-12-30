// What all public pages have: local times, the theme button, and the way to the management UI.
import { localizeTimes } from "./time.js";

localizeTimes();

/** @type {NodeListOf<HTMLElement>} */
const ownerLinks = document.querySelectorAll("[data-owner]");
for (const link of ownerLinks) link.hidden = !isOwnerBrowser();

const page = document.documentElement;
const themeButton = /** @type {HTMLElement} */ (document.getElementById("theme"));
themeButton.hidden = false;
themeButton.addEventListener("click", () => {
  const next = page.dataset.theme === "dark" ? "light" : "dark";
  page.dataset.theme = next;
  try {
    localStorage.setItem("keepstuff-theme", next);
  } catch {
    // Storage is blocked. The choice then lasts until the page is closed.
  }
});
// The system, or another tab, can change it as well.
new MutationObserver(nameTheme).observe(page, { attributeFilter: ["data-theme"] });
nameTheme();

function nameTheme() {
  const label = `Switch to ${page.dataset.theme === "dark" ? "light" : "dark"} mode`;
  themeButton.setAttribute("aria-label", label);
  themeButton.title = label;
}

/**
 * The management UI leaves this mark on the same origin. It only decides whether the link to that
 * UI is worth showing. Opening it still takes a sign-in.
 */
function isOwnerBrowser() {
  try {
    return localStorage.getItem("keepstuff-owner") === "1";
  } catch {
    return false; // Storage is blocked, for example inside another site's frame.
  }
}
