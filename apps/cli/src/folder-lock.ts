import { randomUUID } from "node:crypto";
import { hostname } from "node:os";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { CliError } from "./errors.ts";

/** An empty file whose name says which process on which computer is at work. */
const LOCK = /^\.in-use-(\d+)-(.+)-[0-9a-f-]{36}$/;
export const isLock = (name: string) => LOCK.test(name);
const host = encodeURIComponent(hostname());

/**
 * Keeps other processes that ask for the same out of a folder, until the scope closes. Each one
 * leaves a file of its own first, and looks for those of others then. Two that start together may
 * both give way, but they never both go on, and clearing away what a killed process has left cannot
 * remove the file of one that is running.
 */
export const lockFolder = Effect.fn("lockFolder")(function* (folder: string) {
  const fs = yield* FileSystem.FileSystem;
  const own = `.in-use-${process.pid}-${host}-${randomUUID()}`;
  yield* Effect.acquireRelease(fs.writeFileString(join(folder, own), ""), () =>
    Effect.ignore(fs.remove(join(folder, own), { force: true })),
  );
  for (const name of yield* fs.readDirectory(folder)) {
    const [, pid, owner] = LOCK.exec(name) ?? [];
    if (!pid || name === own) continue;
    const path = join(folder, name);
    if (owner === host && !isRunning(Number(pid))) {
      yield* fs.remove(path, { force: true });
      continue;
    }
    return yield* new CliError({
      code: "UNAVAILABLE",
      message: `Another export to ${folder} is running. If that is wrong, delete ${path}`,
    });
  }
});

function isRunning(pid: number): boolean {
  try {
    return process.kill(pid, 0); // Signal 0 only asks.
  } catch (error) {
    // Anything else means that the process exists, but belongs to somebody else.
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}
