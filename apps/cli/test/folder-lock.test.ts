import { mkdtemp, readdir, rm, stat, utimes, writeFile } from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { TestClock } from "effect/testing";
import { expect, it, vi } from "vitest";
import { lockFolder } from "../src/folder-lock.ts";

vi.mock("node:os", async (original) => ({
  ...(await original<typeof import("node:os")>()),
  uptime: () => 7 * 24 * 60 * 60,
}));

it("shows that it is still at work, however long that takes", async () => {
  const folder = await mkdtemp(join(tmpdir(), "keepstuff-lock-"));
  const longAgo = new Date(0);
  const age = Effect.promise(async () => {
    const [name = ""] = await readdir(folder);
    return { path: join(folder, name), time: (await stat(join(folder, name))).mtimeMs };
  });
  const test = Effect.gen(function* () {
    yield* Effect.forkScoped((yield* lockFolder(folder, "write")).untilTaken);
    const { path } = yield* age;
    yield* Effect.promise(() => utimes(path, longAgo, longAgo));
    yield* TestClock.adjust("30 hours");
    // The file system does not go by the test's clock.
    const waiting = Effect.gen(function* () {
      while ((yield* age).time === 0) yield* Effect.promise(() => new Promise(setImmediate));
    });
    yield* Fiber.join(yield* Effect.forkScoped(waiting));
    expect((yield* age).time).toBeGreaterThan(0);
  });
  const layers = Effect.provide([NodeServices.layer, TestClock.layer()]);
  await Effect.runPromise(test.pipe(Effect.scoped, layers));
  expect(await readdir(folder)).toEqual([]);
});

it("notices that its file was taken away while its computer slept", async () => {
  const folder = await mkdtemp(join(tmpdir(), "keepstuff-lock-"));
  const test = Effect.gen(function* () {
    const working = yield* Effect.forkScoped((yield* lockFolder(folder, "write")).untilTaken);
    yield* Effect.promise(async () => {
      for (const name of await readdir(folder)) await rm(join(folder, name));
    });
    yield* TestClock.adjust("1 minute");
    return yield* Effect.flip(Fiber.join(working));
  });
  const layers = Effect.provide([NodeServices.layer, TestClock.layer()]);
  expect(await Effect.runPromise(test.pipe(Effect.scoped, layers))).toMatchObject({
    code: "UNAVAILABLE",
    message: expect.stringContaining("taken over"),
  });
});

it("takes nothing away from a process of this computer that slept for days", async () => {
  const folder = await mkdtemp(join(tmpdir(), "keepstuff-lock-"));
  const id = "00000000-0000-4000-8000-000000000000";
  const other = join(folder, `.in-use-${process.ppid}-${encodeURIComponent(hostname())}-${id}`);
  await writeFile(other, "");
  const lock = () =>
    Effect.runPromise(
      lockFolder(folder, "write").pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    );
  const daysAgo = (days: number) => new Date(Date.now() - days * 24 * 60 * 60 * 1000);
  await utimes(other, daysAgo(3), daysAgo(3));
  await expect(lock()).rejects.toMatchObject({ code: "UNAVAILABLE" });
  // Before the computer started, the number belonged to something else.
  await utimes(other, daysAgo(9), daysAgo(9));
  await lock();
  expect(await readdir(folder)).toEqual([]);
});
