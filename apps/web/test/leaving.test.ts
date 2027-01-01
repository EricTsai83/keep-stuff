import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { unlessLeaving } from "../src/leaving.ts";

const missing = new Error("Importing a module script failed.");
const leave = () => window.dispatchEvent(new Event("beforeunload"));
const back = () => window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true }));

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("window", new EventTarget());
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** Loads something that breaks off once `before` has happened, and tells when that is reported. */
async function breakOff(before: () => void) {
  const report = vi.fn();
  let fail = () => {};
  const loading = new Promise<never>((_, reject) => {
    fail = () => reject(missing);
  });
  void unlessLeaving(() => loading).catch(report);
  before();
  fail();
  await vi.advanceTimersByTimeAsync(0);
  return report;
}

test("what is really missing is reported at once", async () => {
  expect(await breakOff(() => {})).toHaveBeenCalledWith(missing);
});

test("while somebody leaves nothing is reported, until the page has stayed after all", async () => {
  const report = await breakOff(leave);
  await vi.advanceTimersByTimeAsync(29_000);
  // Another link, as the first one takes long.
  leave();
  await vi.advanceTimersByTimeAsync(29_000);
  expect(report).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1000);
  expect(report).toHaveBeenCalledWith(missing);
});

test("whoever comes back does not have to wait", async () => {
  const report = await breakOff(leave);
  back();
  await vi.advanceTimersByTimeAsync(0);
  expect(report).toHaveBeenCalledWith(missing);
});
