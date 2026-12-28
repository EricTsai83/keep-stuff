const format = new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeStyle: "short" });

/**
 * Formats a UTC timestamp in the reader's time zone, for example "2026-12-28 15:30".
 * @param {string} iso
 */
export const localTime = (iso) => format.format(new Date(iso));

/** Replaces the UTC times the server rendered. */
export function localizeTimes() {
  for (const element of document.querySelectorAll("time")) {
    element.textContent = localTime(element.dateTime);
    element.title = element.dateTime;
  }
}
