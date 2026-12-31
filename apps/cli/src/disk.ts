import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import type { PlatformError } from "effect/PlatformError";
import * as Schema from "effect/Schema";
import { invalidInput } from "./errors.ts";

/** Turns a file or folder that is not there into null. Every other problem stays a failure. */
export const orNull = <A, E, R>(
  effect: Effect.Effect<A, E | PlatformError, R>,
): Effect.Effect<A | null, E | PlatformError, R> =>
  Effect.catchIf(
    effect,
    (error): error is PlatformError => isPlatformError(error) && error.reason._tag === "NotFound",
    () => Effect.succeed(null),
  );

const isPlatformError = (error: unknown): error is PlatformError =>
  error instanceof Error && "_tag" in error && error._tag === "PlatformError";

/** An empty name, as from a variable that is not set, would stand for the current folder. */
export const checkFolderName = (folder: string) =>
  folder === "" ? Effect.fail(invalidInput("The name of the folder is empty")) : Effect.void;

/** Null only if the file does not exist. A damaged one must not pass for one that is not there. */
export const readJson = Effect.fn("readJson")(function* <
  S extends Schema.ConstraintDecoder<unknown>,
>(path: string, schema: S) {
  const fs = yield* FileSystem.FileSystem;
  const text = yield* orNull(fs.readFileString(path));
  if (text === null) return null;
  return yield* Schema.decodeEffect(Schema.fromJsonString(schema))(text).pipe(
    Effect.mapError((error) => invalidInput(`${path} is damaged`, error)),
  );
});

/** Reading a link only works with one. EISDIR is what some disks of Windows say about a folder. */
const NO_LINK = new Set(["ENOENT", "EINVAL", "EISDIR"]);
const isNoLink = (error: PlatformError) => {
  const { cause } = error.reason;
  return cause instanceof Error && "code" in cause && NO_LINK.has(String(cause.code));
};

/** Fails if a link is at this place, or if nobody can tell. What is written or removed below it would be elsewhere. */
export const refuseLink = Effect.fn("refuseLink")(function* (path: string) {
  const fs = yield* FileSystem.FileSystem;
  const isLink = yield* fs.readLink(path).pipe(
    Effect.as(true),
    Effect.catchIf(isNoLink, () => Effect.succeed(false)),
  );
  if (isLink) return yield* invalidInput(`${path} is a link. Replace it by a folder`);
});

/**
 * Replaces the file in one step, so that nobody ever reads half of it. The folder may be from
 * somebody else, so nothing that is there already is written to: it could be a link to any file.
 * Without a mode, a file that is there keeps the one it has.
 */
export const writeText = Effect.fn("writeText")(function* (
  path: string,
  text: string,
  mode?: number,
) {
  const fs = yield* FileSystem.FileSystem;
  const partial = `${path}.partial`;
  const kept = mode ?? (yield* orNull(fs.stat(path)))?.mode;
  yield* fs.remove(partial, { force: true });
  yield* fs.writeFileString(partial, text, { flag: "wx", ...(mode && { mode }) });
  if (kept !== undefined) yield* fs.chmod(partial, kept & 0o777);
  yield* fs.rename(partial, path);
}, Effect.uninterruptible);

export const writeJson = (path: string, value: unknown, mode?: number) =>
  writeText(path, `${JSON.stringify(value, null, 2)}\n`, mode);
