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

const maintenance = { "X-KeepStuff-Maintenance": "true" };
const index = () => Response.json({ items: [] });
const refusal = () => Response.json({ error: { code: "UNAUTHORIZED" } }, { status: 401 });
const closed = () => Response.json({}, { status: 503, headers: maintenance });
const lost = () => Promise.reject(new Error("Lost"));
const unknown = { problem: expect.any(String) };

it.each([
  ["open", index, refusal],
  ["closed", closed, refusal],
  ["closed", index, closed],
  // One that says it is closed counts, whatever happens to the other.
  ["closed", closed, lost],
  ["closed", lost, closed],
  [unknown, index, lost],
  [unknown, lost, refusal],
  [unknown, index, () => new Response("Bad gateway", { status: 502 })],
  [unknown, index, () => new Response(null, { status: 302, headers: { Location: "/login" } })],
  [unknown, () => new Response("Bad gateway", { status: 502 }), refusal],
  [unknown, () => Response.json({ items: [] }, { status: 502 }), refusal],
  [unknown, index, () => Response.json({ error: { code: "UNAUTHORIZED" } }, { status: 502 })],
])("takes the site for what the two Workers say, case %#", async (state, content, manage) => {
  const answers: Record<string, () => Response | Promise<Response>> = {
    "/explore/index.json": content,
    "/api/v1/items": manage,
  };
  vi.stubGlobal("fetch", async (url: string) => answers[new URL(url).pathname]?.());
  expect(await readSiteState()).toEqual(state);
  vi.unstubAllGlobals();
});
