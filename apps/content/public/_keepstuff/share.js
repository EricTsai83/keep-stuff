// Keeps a share page current: offers newer versions, and closes the page once it is withdrawn.
import { localizeTimes, localTime } from "./time.js";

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

localizeTimes();
byId("manage").hidden = !isOwnerBrowser();
if (location.hash) showWork(byId("fixed").getAttribute("href") ?? "");
updateButton.addEventListener("click", showNewest);
document.addEventListener("visibilitychange", () => {
  clearTimeout(timer);
  if (!document.hidden && !withdrawn) check();
});
schedule();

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
  notice.textContent = `有新版 v${version.version}，${localTime(version.publishedAt)} 更新`;
  updateButton.hidden = false;
}

/** Readers choose when to switch, because switching resets whatever they were doing. */
function showNewest() {
  if (!newest) return;
  shownVersion = newest.version;
  document.title = newest.title;
  /** @type {HTMLElement} */ (document.querySelector("h1")).textContent = newest.title;
  byId("version").textContent = `v${newest.version}`;
  const time = /** @type {HTMLTimeElement} */ (document.querySelector("#published time"));
  time.dateTime = newest.publishedAt;
  localizeTimes();
  byId("fixed").setAttribute("href", newest.url);
  showWork(newest.url);
  notice.textContent = "";
  updateButton.hidden = true;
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
}

function withdraw() {
  withdrawn = true;
  byId("work").remove();
  byId("fixed").remove();
  updateButton.hidden = true;
  notice.textContent = "作品已停止分享或刪除";
  document.body.classList.add("withdrawn");
}
