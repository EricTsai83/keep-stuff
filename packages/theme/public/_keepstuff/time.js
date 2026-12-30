// Times are stored in UTC, and shown in the time zone of whoever looks at them. The management UI
// uses these as well.

const time = new Intl.DateTimeFormat("en-US", { timeStyle: "short", hourCycle: "h23" });
const full = new Intl.DateTimeFormat("en-US", {
  dateStyle: "long",
  timeStyle: "short",
  hourCycle: "h23",
});
const DAY = 86_400_000;

/**
 * "Today", "Yesterday", "Dec 26", or "Dec 26, 2025" for another year.
 * @param {string} iso
 */
export function day(iso) {
  const at = new Date(iso);
  const now = new Date();
  const days = Math.round(
    (new Date(now).setHours(0, 0, 0, 0) - new Date(at).setHours(0, 0, 0, 0)) / DAY,
  );
  if (days === 0) return "Today";
  if (days === 1) return "Yesterday";
  const year = at.getFullYear() === now.getFullYear() ? undefined : "numeric";
  return at.toLocaleDateString("en-US", { month: "short", day: "numeric", year });
}

/** @param {string} iso */
export const moment = (iso) => `${day(iso)}, ${time.format(new Date(iso))}`;

/**
 * For the middle of a sentence: "published today, 09:30".
 * @param {string} iso
 */
export const inline = (iso) =>
  moment(iso).replace(/^(Today|Yesterday)/, (word) => word.toLowerCase());

/** @param {string} iso */
export const exact = (iso) => full.format(new Date(iso));

/** Replaces the UTC times that the server wrote. */
export function localizeTimes() {
  for (const element of document.querySelectorAll("time")) {
    const { dateTime } = element;
    element.textContent = element.closest("[data-sentence]") ? inline(dateTime) : moment(dateTime);
    element.title = exact(dateTime);
  }
}
