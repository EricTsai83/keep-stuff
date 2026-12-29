import { mkdtemp, readdir, stat, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { TestClock } from "effect/testing";
import { expect, it } from "vitest";
import { lockFolder } from "../src/folder-lock.ts";

it("shows that it is still at work, however long that takes", async () => {
  const folder = await mkdtemp(join(tmpdir(), "keepstuff-lock-"));
  const longAgo = new Date(0);
  const age = Effect.promise(async () => {
    const [name = ""] = await readdir(folder);
    return { path: join(folder, name), time: (await stat(join(folder, name))).mtimeMs };
  });
  const test = Effect.gen(function* () {
    yield* lockFolder(folder, "write");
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
