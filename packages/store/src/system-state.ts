import { VersionConflict } from "@keepstuff/core";
import * as Effect from "effect/Effect";
import { first, run, type Statement } from "./database.ts";
import { StoreFault } from "./state.ts";

export const readState = (key: string) =>
  Effect.map(
    first<{ value: string }>("SELECT value FROM system_state WHERE key = ?1", key),
    (row) => row?.value ?? null,
  );

export const setState = (key: string, value: string): Statement => [
  `INSERT INTO system_state (key, value) VALUES (?1, ?2)
   ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
  key,
  value,
];

export const writeState = (key: string, value: string | null) =>
  Effect.asVoid(
    value === null
      ? run("DELETE FROM system_state WHERE key = ?1", key)
      : run(...setState(key, value)),
  );

/**
 * Rebuilding and cleaning up take many steps, and each step must know that it still belongs to the
 * latest run. D1 holds the ID of that run: starting another one replaces it, and restoring D1 takes
 * it back.
 */
export const REBUILD_RUN = "rebuild_run";
const CLEANUP_RUN = "cleanup_run";

/** SQL that holds while a run is the latest one, so that a statement can depend on it. */
const isLatest = (key: string) => (parameter: string) =>
  `EXISTS (SELECT 1 FROM system_state WHERE key = '${key}' AND value = ${parameter})`;
export const isLatestRebuild = isLatest(REBUILD_RUN);
export const isLatestCleanup = isLatest(CLEANUP_RUN);

export const startCleanup = Effect.gen(function* () {
  const cleanup = crypto.randomUUID();
  yield* writeState(CLEANUP_RUN, cleanup);
  return cleanup;
});

/** Rejects the steps of a rebuild that another one has replaced. */
export const confirmRebuild = Effect.fn("confirmRebuild")(function* (rebuild: string) {
  if ((yield* readState(REBUILD_RUN)) === rebuild) return;
  return yield* new VersionConflict({ message: "Another rebuild was started after this one" });
});

/** Comes right before anything is erased from R2, where no statement can check it. */
export const confirmCleanup = Effect.fn("confirmCleanup")(function* (cleanup: string) {
  if ((yield* readState(CLEANUP_RUN)) === cleanup) return;
  return yield* new StoreFault({
    message: "The database was restored while the cleanup was running",
  });
});
