import { expect, it, vi } from "vitest";
import { day } from "../src/time.ts";

it("uses local days across New Year and gives the year only where needed", () => {
  vi.useFakeTimers();
  try {
    vi.setSystemTime(new Date(2027, 0, 1, 12));
    const label = (date: number) => day(new Date(2027, 0, date, 12).toISOString());
    expect([-1, 0, 1, 2, 3].map(label)).toEqual([
      "Dec 30, 2026",
      "Yesterday",
      "Today",
      "Tomorrow",
      "Jan 3",
    ]);
  } finally {
    vi.useRealTimers();
  }
});
