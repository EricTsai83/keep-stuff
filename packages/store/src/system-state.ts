import { VersionConflict } from "@keepstuff/core";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { batch, first, quoted, run, type Sql, sql } from "./database.ts";
import { StoreFault } from "./state.ts";

const ValueRow = Schema.Struct({ value: Schema.String });

export const readState = (key: string) =>
  Effect.map(
    first(ValueRow, sql`SELECT value FROM system_state WHERE key = ${key}`),
    (row) => row?.value ?? null,
  );

export const setState = (
  key: string,
  value: string,
) => sql`INSERT INTO system_state (key, value) VALUES (${key}, ${value})
   ON CONFLICT (key) DO UPDATE SET value = excluded.value`;

export const writeState = (key: string, value: string | null) =>
  Effect.asVoid(
    value === null
      ? run(sql`DELETE FROM system_state WHERE key = ${key}`)
      : run(setState(key, value)),
  );

/**
 * Rebuilding and cleaning up take many steps, and each step must know that it still belongs to the
 * latest run. D1 holds the ID of that run. Starting another one replaces it, restoring D1 takes it
 * back, and a rebuild that has finished gives it up, so that none of its steps can run once more.
 */
export const REBUILD_RUN = "rebuild_run";
export const CLEANUP_RUN = "cleanup_run";
/** That of the guests goes on next to the owner's. */
export const GUEST_CLEANUP_RUN = "guest_cleanup_run";
type CleanupKey = typeof CLEANUP_RUN | typeof GUEST_CLEANUP_RUN;

/** SQL that holds while a cleanup is the latest one, so that a statement can depend on it. */
export const isLatestCleanup = (cleanup: string, key: CleanupKey = CLEANUP_RUN) =>
  sql`EXISTS (SELECT 1 FROM system_state WHERE key = ${quoted(key)} AND value = ${cleanup})`;

export const startCleanup = (cleanup: string) => writeState(CLEANUP_RUN, cleanup);

/** Rejects the steps of a rebuild that is over. */
export const confirmRebuild = Effect.fn("confirmRebuild")(function* (rebuild: string) {
  if ((yield* readState(REBUILD_RUN)) === rebuild) return;
  return yield* new VersionConflict({
    message: "Another rebuild was started after this one, or it has finished already",
  });
});

/** Runs all statements in one transaction, unless another run has taken the place of this one. */
const batchOfRun = (key: typeof REBUILD_RUN | CleanupKey, id: string, statements: readonly Sql[]) =>
  batch([
    // The subquery is NULL for any other run, which fails NOT NULL and rolls back.
    sql`INSERT INTO system_state (key, value)
       VALUES (${key}, (SELECT value FROM system_state WHERE key = ${key} AND value = ${id}))
       ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
    ...statements,
  ]).pipe(Effect.map((results) => results.slice(1)));

/**
 * A step may have been waiting for R2 since it was confirmed, so whatever a rebuild finds out has to
 * go through here. The rest is right at any time: revoking tokens and writing to the journal.
 */
export const rebuildBatch = (rebuild: string, statements: readonly Sql[]) =>
  batchOfRun(REBUILD_RUN, rebuild, statements).pipe(Effect.tapError(() => confirmRebuild(rebuild)));

/** The same for what a cleanup erases from D1 or finds out. */
export const cleanupBatch = (
  cleanup: string,
  statements: readonly Sql[],
  key: CleanupKey = CLEANUP_RUN,
) => batchOfRun(key, cleanup, statements).pipe(Effect.tapError(() => confirmCleanup(cleanup, key)));

/** Comes right before anything is erased from R2, where no statement can check it. */
export const confirmCleanup = Effect.fn("confirmCleanup")(function* (
  cleanup: string,
  key: CleanupKey = CLEANUP_RUN,
) {
  if ((yield* readState(key)) === cleanup) return;
  return yield* new StoreFault({
    message: "The database was restored or rebuilt while the cleanup was running",
  });
});
