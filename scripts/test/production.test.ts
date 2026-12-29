import { expect, it, vi } from "vitest";
import { readSiteState, waitUntilClosed } from "../production.ts";

/** What the addresses answer, and how long each round takes. The time is made up. */
const world = vi.hoisted(() => ({ time: 0, round: 0, pause: 1000, isOpen: (_: string) => false }));

vi.mock("node:https", () => ({
  request: (url: string, _options: unknown, answer: (response: unknown) => void) => ({
    on: () => {},
    end: () => {
      const headers = world.isOpen(new URL(url).pathname)
        ? {}
        : { "x-keepstuff-maintenance": "true" };
      answer({ resume: () => {}, headers });
    },
  }),
}));
vi.mock("node:timers/promises", () => ({
  setTimeout: async () => {
    world.round++;
    world.time += world.pause;
    world.pause = 1000; // Only the first one is longer.
  },
}));

/** Returns how many seconds it waited, or null if it gave up. */
async function wait(isOpen: (path: string) => boolean, firstPause = 1000) {
  Object.assign(world, { time: 0, round: 0, pause: firstPause, isOpen });
  vi.spyOn(Date, "now").mockImplementation(() => world.time);
  vi.spyOn(console, "log").mockReturnValue();
  vi.spyOn(console, "error").mockReturnValue();
  vi.spyOn(process, "exit").mockImplementation(() => {
    throw new Error("exit");
  });
  try {
    await waitUntilClosed();
    return Math.floor(world.time / 1000);
  } catch {
    return null;
  } finally {
    vi.restoreAllMocks();
  }
}

it("waits until every address has been closed for a minute without interruption", async () => {
  expect(await wait(() => false)).toBe(61);
  expect(await wait(() => world.round === 30)).toBe(92);
});

it("gives up if only the host of the author's pages stays open", async () => {
  expect(await wait((path) => path === "/")).toBeNull();
});

it("does not count the time that the computer slept", async () => {
  expect(await wait(() => world.round === 0, 100_000)).toBe(161);
  expect(await wait(() => false, 100_000)).toBe(161);
});

it.each([
  ["open", []],
  ["closed", ["/explore/index.json"]],
  ["closed", ["/api/v1/items"]],
])("takes the site for %s if these say that they are closed: %s", async (state, closed) => {
  vi.stubGlobal("fetch", async (url: string) => {
    const isClosed = (closed as string[]).includes(new URL(url).pathname);
    const headers = isClosed ? { "X-KeepStuff-Maintenance": "true" } : undefined;
    return Response.json({ items: [] }, { headers });
  });
  expect(await readSiteState()).toBe(state);
  vi.unstubAllGlobals();
});
