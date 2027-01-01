// Times are stored in UTC, and shown in the time zone of whoever looks at them.

const time = new Intl.DateTimeFormat("en-US", { timeStyle: "short", hourCycle: "h23" });
const full = new Intl.DateTimeFormat("en-US", {
  dateStyle: "long",
  timeStyle: "short",
  hourCycle: "h23",
});
const short = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" });
const dated = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  year: "numeric",
});
const DAY = 86_400_000;

/** "Today", "Yesterday", "Tomorrow", "Dec 26", or "Dec 26, 2025" for another year. */
export function day(iso: string) {
  const at = new Date(iso);
  const now = new Date();
  const days = Math.round(
    (new Date(now).setHours(0, 0, 0, 0) - new Date(at).setHours(0, 0, 0, 0)) / DAY,
  );
  if (days === 0) return "Today";
  if (days === 1) return "Yesterday";
  if (days === -1) return "Tomorrow";
  return (at.getFullYear() === now.getFullYear() ? short : dated).format(at);
}

export const clock = (iso: string) => time.format(new Date(iso));

export const moment = (iso: string) => `${day(iso)}, ${clock(iso)}`;

/** For the middle of a sentence: "published today, 09:30". */
export const inline = (iso: string) =>
  moment(iso).replace(/^(Today|Yesterday|Tomorrow)/, (word) => word.toLowerCase());

export const exact = (iso: string) => full.format(new Date(iso));
