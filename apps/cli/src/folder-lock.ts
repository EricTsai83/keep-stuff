import { randomUUID } from "node:crypto";
import { hostname } from "node:os";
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
 * A process that is at work shows that all the time. One that has not for this long was killed, or
 * its computer sleeps. The computer may have a new name since, or have given the number of the
 * process to another one, and then nothing else would tell that nobody is at work.
 */
const LONGEST_MS = 24 * 60 * 60 * 1000;
const SIGN_OF_LIFE_MS = 60 * 1000;

/**
 * Keeps other exports and imports out of a backup, until the scope closes. Each one leaves a file
 * of its own first, and looks for those of others then. Two that start together may both give way,
 * but they never both go on, and clearing away what a killed process has left cannot remove the
 * file of one that is running.
 *
 * A backup can be on a disk that is read-only. Reading it goes on without a file then, which only
 * an export from a computer that can write there would miss.
 */
export const lockFolder = Effect.fn("lockFolder")(function* (
  folder: string,
  use: "read" | "write",
) {
  const fs = yield* FileSystem.FileSystem;
  const own = `.in-use-${process.pid}-${host}-${randomUUID()}`;
  const announce = fs.writeFileString(join(folder, own), "").pipe(
    Effect.catchIf(
      (error) => use === "read" && isReadOnly(error),
      () => progress(`${folder} is read-only. Let no export write to it before this ends`),
    ),
  );
  yield* Effect.acquireRelease(announce, () =>
    Effect.ignore(fs.remove(join(folder, own), { force: true })),
  );
  yield* Clock.currentTimeMillis.pipe(
    Effect.flatMap((time) => fs.utimes(join(folder, own), new Date(time), new Date(time))),
    Effect.ignore, // There is no file in a read-only folder.
    Effect.delay(SIGN_OF_LIFE_MS),
    Effect.forever,
    Effect.forkScoped,
  );
  for (const name of yield* fs.readDirectory(folder)) {
    const [, pid, owner] = LOCK.exec(name) ?? [];
    if (!pid || name === own) continue;
    const path = join(folder, name);
    if ((owner === host && !isRunning(Number(pid))) || (yield* isOutdated(path))) {
      yield* Effect.ignore(fs.remove(path, { force: true })); // Clears up, if it can.
      continue;
    }
    return yield* new CliError({
      code: "UNAVAILABLE",
      message: `Another export or import is using ${folder}. If that is wrong, delete ${path}`,
    });
  }
});

const READ_ONLY = new Set(["EACCES", "EPERM", "EROFS"]);
const isReadOnly = ({ reason }: PlatformError) =>
  READ_ONLY.has((reason.cause as NodeJS.ErrnoException | undefined)?.code ?? "");

const isOutdated = Effect.fn("isOutdated")(function* (path: string) {
  const fs = yield* FileSystem.FileSystem;
  const info = yield* orNull(fs.stat(path));
  if (info === null) return true;
  const since = Option.getOrUndefined(info.mtime);
  return since !== undefined && since.getTime() < (yield* Clock.currentTimeMillis) - LONGEST_MS;
});

function isRunning(pid: number): boolean {
  try {
    return process.kill(pid, 0); // Signal 0 only asks.
  } catch (error) {
    // Anything else means that the process exists, but belongs to somebody else.
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}
