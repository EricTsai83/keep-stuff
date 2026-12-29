import { randomUUID } from "node:crypto";
import { hostname, uptime } from "node:os";
import { join } from "node:path";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import type { PlatformError } from "effect/PlatformError";
import { orNull } from "./disk.ts";
import { CliError } from "./errors.ts";
import { progress } from "./output.ts";

/** An empty file whose name says which process on which computer is at work. */
const LOCK = /^\.in-use-(\d+)-(.+)-[0-9a-f-]{36}$/;
export const isLock = (name: string) => LOCK.test(name);
const host = encodeURIComponent(hostname());
/**
 * A process that is at work shows that all the time. One on another computer that has not for this
 * long was killed, or its computer sleeps. Nothing here can tell which. If it wakes up, it finds
 * its file gone, and stops. The computer may also be this one, with a new name since.
 */
const LONGEST_MS = 24 * 60 * 60 * 1000;
const SIGN_OF_LIFE_MS = 60 * 1000;

/**
 * Keeps other exports and imports out of a backup, until the scope closes. Each one leaves a file
 * of its own first, and looks for those of others then. Two that start together may both give way,
 * but they never both go on, and clearing away what a killed process has left cannot remove the
 * file of one that is running.
 *
 * What uses the folder has to run against `untilTaken`, which shows that it is still at work, and
 * fails once the file is gone. `confirm` asks at once, for what must not happen after that.
 *
 * A backup can be on a disk that is read-only. Reading it goes on without a file then, which only
 * an export from a computer that can write there would miss.
 */
export const lockFolder = Effect.fn("lockFolder")(function* (
  folder: string,
  use: "read" | "write",
) {
  const fs = yield* FileSystem.FileSystem;
  const own = join(folder, `.in-use-${process.pid}-${host}-${randomUUID()}`);
  const announce = fs.writeFileString(own, "").pipe(
    Effect.as(true),
    Effect.catchIf(
      (error) => use === "read" && isReadOnly(error),
      () =>
        Effect.as(
          progress(`${folder} is read-only. Let no export write to it before this ends`),
          false,
        ),
    ),
  );
  const isLocked = yield* Effect.acquireRelease(announce, () =>
    Effect.ignore(fs.remove(own, { force: true })),
  );
  for (const name of yield* fs.readDirectory(folder)) {
    const path = join(folder, name);
    if (path === own || !isLock(name)) continue;
    if (yield* isAbandoned(name, path)) {
      yield* Effect.ignore(fs.remove(path, { force: true })); // Clears up, if it can.
      continue;
    }
    return yield* new CliError({
      code: "UNAVAILABLE",
      message: `Another export or import is using ${folder}. If that is wrong, delete ${path}`,
    });
  }

  const showLife = Effect.gen(function* () {
    const time = new Date(yield* Clock.currentTimeMillis);
    // A disk that cannot be reached for a moment says nothing about the file.
    const isThere = yield* orNull(Effect.as(fs.utimes(own, time, time), true)).pipe(
      Effect.orElseSucceed(() => true),
    );
    if (isThere) return;
    const message = `Another export or import has taken over ${folder}. Run this again`;
    return yield* new CliError({ code: "UNAVAILABLE", message });
  });
  const untilTaken = showLife.pipe(Effect.delay(SIGN_OF_LIFE_MS), Effect.forever);
  return isLocked
    ? { confirm: showLife, untilTaken }
    : { confirm: Effect.void, untilTaken: Effect.never };
});

/**
 * On this computer, the number of the process tells, unless it is from before the last restart. That
 * one may have slept for long, and would not notice in time if its file was taken away.
 */
const isAbandoned = Effect.fn("isAbandoned")(function* (name: string, path: string) {
  const fs = yield* FileSystem.FileSystem;
  const [, pid, owner] = LOCK.exec(name) ?? [];
  const info = yield* orNull(fs.stat(path));
  if (info === null) return true;
  const lastSign = Option.getOrUndefined(info.mtime)?.getTime() ?? Number.POSITIVE_INFINITY;
  const time = yield* Clock.currentTimeMillis;
  if (owner !== host) return lastSign < time - LONGEST_MS;
  return !isRunning(Number(pid)) || lastSign < time - uptime() * 1000;
});

const READ_ONLY = new Set(["EACCES", "EPERM", "EROFS"]);
const isReadOnly = ({ reason }: PlatformError) =>
  READ_ONLY.has((reason.cause as NodeJS.ErrnoException | undefined)?.code ?? "");

function isRunning(pid: number): boolean {
  try {
    return process.kill(pid, 0); // Signal 0 only asks.
  } catch (error) {
    // Anything else means that the process exists, but belongs to somebody else.
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}
