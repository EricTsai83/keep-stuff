// Keeps a share page current: offers newer versions, and closes the page once it is withdrawn.
import "./site.js";
import { localizeTimes } from "./time.js";

const CHECK_INTERVAL_MS = 60_000;
const MAX_INTERVAL_MS = 10 * 60_000;
const CHECK_TIMEOUT_MS = 20_000;

/** @typedef {{ version: number, title: string, publishedAt: string, url: string }} Version */

const byId = (/** @type {string} */ id) => /** @type {HTMLElement} */ (document.getElementById(id));
const notice = byId("notice");
const updateButton = byId("update");

let shownVersion = Number(document.body.dataset.version);
let interval = CHECK_INTERVAL_MS;
/** @type {number | undefined} */
let timer;
/** @type {Version | undefined} */
let newest;
let withdrawn = false;
let checking = false;

// Still there if theme.js did not arrive.
const template = /** @type {HTMLTemplateElement | null} */ (
  document.querySelector(".share > template")
);
if (template) {
  const work = /** @type {HTMLIFrameElement} */ (template.content.firstElementChild);
  work.src += location.hash;
  template.replaceWith(work);
}

const copyButton = byId("copy");
const byHand = /** @type {HTMLDialogElement} */ (document.getElementById("by-hand"));
copyButton.hidden = false;
copyButton.addEventListener("click", copyLink);
byId("close").addEventListener("click", () => byHand.close());
updateButton.addEventListener("click", showNewest);
document.addEventListener("visibilitychange", () => {
  clearTimeout(timer);
  if (!document.hidden && !withdrawn) check();
});
schedule();

/** The address that goes on showing the latest version, whatever is on the screen now. */
async function copyLink() {
  const canonical = /** @type {HTMLLinkElement} */ (document.querySelector("link[rel=canonical]"));
  try {
    await navigator.clipboard.writeText(canonical.href);
    copyButton.classList.add("copied");
    byId("copied").textContent = "Copied";
    setTimeout(() => {
      copyButton.classList.remove("copied");
      byId("copied").textContent = "";
    }, 2000);
  } catch {
    // The browser refuses, as it does inside another site's frame.
    const input = /** @type {HTMLInputElement} */ (byId("link"));
    input.value = canonical.href;
    byHand.showModal();
    input.select();
  }
}

function schedule() {
  clearTimeout(timer);
  if (!document.hidden) timer = setTimeout(check, interval);
}

async function check() {
  if (checking) return; // The check under way schedules the next one.
  checking = true;
  try {
    // Without a limit, a connection that hangs would end the checks for good.
    const signal = AbortSignal.timeout(CHECK_TIMEOUT_MS);
    const url = document.body.dataset.versionsUrl ?? "";
    const response = await fetch(url, { cache: "no-cache", signal });
    if (response.status === 404) return withdraw();
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    /** @type {{ versions: Version[] }} */
    const { versions } = await response.json();
    interval = CHECK_INTERVAL_MS;
    offer(versions[0]);
  } catch {
    // Offline or a brief outage. Keep showing the page and ask less often.
    interval = Math.min(interval * 2, MAX_INTERVAL_MS);
  } finally {
    checking = false;
  }
  schedule();
}

/** @param {Version | undefined} version */
function offer(version) {
  if (!version || version.version <= shownVersion) return;
  if (version.version === newest?.version) return;
  newest = version;
  // In place of the date, so that the page below never moves.
  notice.textContent = `v${version.version} is out. Updating restarts the page.`;
  notice.title = notice.textContent;
  updateButton.hidden = false;
  // It is about to become invisible.
  if (document.activeElement === byId("fixed")) updateButton.focus({ preventScroll: true });
}

/** Readers choose when to switch, because switching resets whatever they were doing. */
function showNewest() {
  if (!newest) return;
  shownVersion = newest.version;
  document.title = newest.title;
  const heading = /** @type {HTMLElement} */ (document.querySelector("h1"));
  heading.textContent = newest.title;
  heading.title = newest.title;
  byId("version").textContent = `v${newest.version}`;
  const time = /** @type {HTMLTimeElement} */ (document.querySelector("#published time"));
  time.dateTime = newest.publishedAt;
  localizeTimes();
  byId("fixed").setAttribute("href", newest.url);
  byId("fixed").title = `Open v${newest.version} only`;
  notice.textContent = "";
  notice.title = "";
  updateButton.hidden = true;
  // The button that was pressed is gone.
  showWork(newest.url).focus();
}

/**
 * Swaps the frame for a fresh one, so the back button does not step through versions.
 * @param {string} url
 */
function showWork(url) {
  const current = /** @type {HTMLIFrameElement} */ (byId("work"));
  const next = /** @type {HTMLIFrameElement} */ (current.cloneNode());
  next.src = url + location.hash;
  next.title = document.title;
  current.replaceWith(next);
  return next;
}

function withdraw() {
  withdrawn = true;
  byId("work").remove();
  copyButton.remove();
  document.querySelector(".state")?.remove();
  const strong = document.createElement("strong");
  strong.textContent = "This page isn’t available";
  const gone = byId("gone");
  gone.classList.add("message");
  gone.append(strong, "The author stopped sharing it, or deleted it.");
}
