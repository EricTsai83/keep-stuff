import { VersionConflict } from "@keepstuff/core";
import * as Effect from "effect/Effect";
import { batch, first, run, type Statement } from "./database.ts";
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
 * latest run. D1 holds the ID of that run. Starting another one replaces it, restoring D1 takes it
 * back, and a rebuild that has finished gives it up, so that none of its steps can run once more.
 */
export const REBUILD_RUN = "rebuild_run";
export const CLEANUP_RUN = "cleanup_run";

/** SQL that holds while a cleanup is the latest one, so that a statement can depend on it. */
export const isLatestCleanup = (parameter: string) =>
  `EXISTS (SELECT 1 FROM system_state WHERE key = '${CLEANUP_RUN}' AND value = ${parameter})`;

export const startCleanup = Effect.gen(function* () {
  const cleanup = crypto.randomUUID();
  yield* writeState(CLEANUP_RUN, cleanup);
  return cleanup;
});

/** Rejects the steps of a rebuild that is over. */
export const confirmRebuild = Effect.fn("confirmRebuild")(function* (rebuild: string) {
  if ((yield* readState(REBUILD_RUN)) === rebuild) return;
  return yield* new VersionConflict({
    message: "Another rebuild was started after this one, or it has finished already",
  });
});

/** Runs all statements in one transaction, unless another run has taken the place of this one. */
const batchOfRun = <Row extends object>(
  key: typeof REBUILD_RUN | typeof CLEANUP_RUN,
  id: string,
  statements: readonly Statement[],
) =>
  batch<Row>([
    // The subquery is NULL for any other run, which fails NOT NULL and rolls back.
    [
      `INSERT INTO system_state (key, value)
       VALUES (?1, (SELECT value FROM system_state WHERE key = ?1 AND value = ?2))
       ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
      key,
      id,
    ],
    ...statements,
  ]).pipe(Effect.map((results) => results.slice(1)));

/**
 * A step may have been waiting for R2 since it was confirmed, so whatever a rebuild finds out has to
 * go through here. The rest is right at any time: revoking tokens and writing to the journal.
 */
export const rebuildBatch = <Row extends object = object>(
  rebuild: string,
  statements: readonly Statement[],
) =>
  batchOfRun<Row>(REBUILD_RUN, rebuild, statements).pipe(
    Effect.tapError(() => confirmRebuild(rebuild)),
  );

/** The same for what a cleanup erases from D1 or finds out. */
export const cleanupBatch = (cleanup: string, statements: readonly Statement[]) =>
  batchOfRun(CLEANUP_RUN, cleanup, statements).pipe(Effect.tapError(() => confirmCleanup(cleanup)));

/** Comes right before anything is erased from R2, where no statement can check it. */
export const confirmCleanup = Effect.fn("confirmCleanup")(function* (cleanup: string) {
  if ((yield* readState(CLEANUP_RUN)) === cleanup) return;
  return yield* new StoreFault({
    message: "The database was restored or rebuilt while the cleanup was running",
  });
});
