import type { CleanupProblem } from "@keepstuff/core";
import * as Clock from "effect/Clock";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import { sweepBlobs } from "./blobs.ts";
import { inBucket } from "./bucket.ts";
import { all, batch, first, run, type Statement } from "./database.ts";
import { purgeDeletedItems } from "./deletion.ts";
import { BLOBS, isOwners } from "./files.ts";
import {
  applyRevocations,
  compareRecords,
  confirmWithdrawals,
  countPendingJournal,
  markLostRecords,
  PENDING_WITHDRAWALS,
  retryPendingJournal,
} from "./journal.ts";
import { now, OWNER } from "./state.ts";
import {
  CLEANUP_RUN,
  GUEST_CLEANUP_RUN,
  isLatestCleanup,
  REBUILD_RUN,
  readState,
  rebuildBatch,
  setState,
  writeState,
} from "./system-state.ts";

const LAST_RUN = "last_maintenance_at";
const CLEANUP_PROBLEM = "cleanup_problem";
/**
 * When the first cleanup began that nobody has made up for yet. If that is long ago, it failed, also
 * if Cloudflare stopped it before it could say so. Only a cleanup that succeeds settles it.
 */
const CLEANUP_STARTED = "cleanup_started_at";
/** Cloudflare stops scheduled work after 15 minutes at the latest. */
const LONGEST_CLEANUP_MS = 20 * 60 * 1000;
export const LAST_BACKUP = "last_backup_at";
/** `pnpm release` reads this before it opens the site again. See scripts/production.ts. */
const REBUILT_AT = "rebuilt_at";

export const runHourlyMaintenance = Effect.fn("runHourlyMaintenance")(function* () {
  const { failed } = yield* retryPendingJournal();
  yield* writeState(LAST_RUN, yield* now);
  let cursor: string | undefined;
  do {
    cursor = (yield* applyRevocations(cursor)).cursor;
  } while (cursor);

  const rebuild = yield* readState(REBUILD_RUN);
  // Someone who opens the site without a rebuild should not have to wait a day for the warning.
  const { state } = yield* compareWithJournal(failed);
  if (state === "behind") yield* writeState(CLEANUP_PROBLEM, "DATABASE_BEHIND");
  if (state === "current") {
    // While the journal agrees with D1, no item has a conflict. A rebuild that was started since
    // the comparison may have found one.
    yield* run(
      `${FORGET_CONFLICTS} AND NOT EXISTS (
         SELECT 1 FROM system_state WHERE key = '${REBUILD_RUN}' AND value <> ?1)`,
      rebuild ?? "",
    );
    const { cleanupProblem } = yield* getMaintenanceState();
    if (cleanupProblem === "DATABASE_BEHIND") yield* clearCleanupProblem;
  }
  // Better Auth only forgets a session when somebody still comes with it. Nothing depends on this,
  // so it is last.
  yield* run(`DELETE FROM "session" WHERE "expiresAt" < ?1`, yield* now);
  return { failed, state };
});

/**
 * Erases what is no longer needed. This is the only work that destroys files, so it first makes
 * sure that D1 can be trusted to know which files are needed.
 */
const cleanUp = Effect.fn("cleanUp")(function* (time: number, cleanup: string, started: string) {
  const nothing = { isWaiting: false, purged: 0, removed: 0 };
  // Restoring D1 takes this back as well. A cleanup that is under way then notices, instead of
  // erasing the files of versions that D1 has just forgotten. So it comes before the comparison.
  const start = run(
    `INSERT INTO system_state (key, value) VALUES (?1, ?2), (?3, ?4)
     ON CONFLICT (key) DO UPDATE SET value = excluded.value WHERE key <> ?3`,
    CLEANUP_RUN,
    cleanup,
    CLEANUP_STARTED,
    started,
  );
  yield* Effect.tapError(start, () =>
    // An earlier warning says more. This cleanup has not found out anything.
    run(
      `INSERT INTO system_state (key, value) VALUES (?1, 'FAILED'), (?2, ?3)
       ON CONFLICT (key) DO NOTHING`,
      CLEANUP_PROBLEM,
      CLEANUP_STARTED,
      started,
    ),
  );
  const { failed: unwritten } = yield* retryPendingJournal();
  const { state, kept } = yield* compareWithJournal(unwritten);
  if (state === "behind") return { problem: "DATABASE_BEHIND" as const, ...nothing };
  if (state === "waiting") return { ...nothing, problem: null, isWaiting: true };

  const { purged, failed } = yield* purgeDeletedItems(time, cleanup);
  // Only the journal knows which files these versions need. Purging their items settles it.
  const { removed } = yield* sweepBlobs(time, cleanup, kept === 0);
  const lostRecords = yield* markLostRecords(cleanup);
  if (lostRecords > 0) yield* Console.error({ event: "journal_records_lost", lostRecords });
  const problem = failed === 0 ? null : ("FAILED" as const);
  return { ...nothing, problem, purged, removed };
});

/** One that did not get to clean up only takes back its own start, and settles no earlier one. */
const forgetStart = (cleanup: string, started: string): Statement => [
  `DELETE FROM system_state WHERE key = ?1 AND value = ?2 AND ${isLatestCleanup("?3")}`,
  CLEANUP_STARTED,
  started,
  cleanup,
];

/** Tells the management UI how a cleanup went, unless there has been another one since. */
const reportCleanup = (problem: CleanupProblem | null, cleanup: string, started: string) => {
  const isLatest = isLatestCleanup("?2");
  const forget = `DELETE FROM system_state WHERE key = ?1 AND ${isLatest}`;
  return batch([
    [forget, CLEANUP_PROBLEM, cleanup],
    ...(problem === null ? [[forget, CLEANUP_STARTED, cleanup] as const] : []),
    ...(problem === "DATABASE_BEHIND" ? [forgetStart(cleanup, started)] : []),
    [
      `INSERT INTO system_state (key, value)
       SELECT ?1, ?3 WHERE ?3 IS NOT NULL AND ${isLatest}
       ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
      CLEANUP_PROBLEM,
      cleanup,
      problem,
    ],
  ]);
};

/**
 * A cleanup that broke off has not found out whether an earlier warning still holds, and that one
 * may say more.
 */
const reportFailure = (cleanup: string) =>
  run(
    `INSERT INTO system_state (key, value) SELECT ?1, 'FAILED' WHERE ${isLatestCleanup("?2")}
     ON CONFLICT (key) DO NOTHING`,
    CLEANUP_PROBLEM,
    cleanup,
  );

/** Also leaves word of how it went. One that has to wait has found out nothing new. */
export const runDailyMaintenance = Effect.fn("runDailyMaintenance")(function* (at?: number) {
  const time = at ?? (yield* Clock.currentTimeMillis);
  const cleanup = crypto.randomUUID();
  const started = yield* now;
  return yield* Effect.onExit(cleanUp(time, cleanup, started), (exit) => {
    if (Exit.isFailure(exit)) return reportFailure(cleanup);
    return exit.value.isWaiting
      ? run(...forgetStart(cleanup, started))
      : reportCleanup(exit.value.problem, cleanup, started);
  });
});

/**
 * Tells whether D1 knows everything the journal does, after an attempt to write what is pending, and
 * how many versions of deleted items it does not know. Nobody can settle those, but they are kept.
 */
const compareWithJournal = Effect.fn("compareWithJournal")(function* (unwritten: number) {
  // A version that waits to be journaled looks just like one that D1 has forgotten. If there are
  // too many for one run, the next ones go on, and cleaning up can wait.
  if (unwritten === 0 && (yield* countPendingJournal()) > 0) {
    return { state: "waiting" as const, kept: 0 };
  }
  let compared = yield* compareRecords();
  // A publish that was just being confirmed looks the same for a moment.
  if (compared.unknown > 0) compared = yield* compareRecords();
  const { unknown, kept, unmarked, unreadable } = compared;
  if (unknown === 0 && !(yield* isDatabaseBlank)) {
    return { state: unmarked > 0 ? ("waiting" as const) : ("current" as const), kept };
  }
  yield* Console.error({
    event: "database_behind",
    unknownRecords: unknown,
    ...(unreadable.length > 0 && { unreadable: unreadable.slice(0, 10) }),
  });
  return { state: "behind" as const, kept };
});

const FORGET_CONFLICTS = "UPDATE items SET has_conflict = 0 WHERE has_conflict = 1";

/**
 * Drafts leave no journal records. Without any item, files can only belong to lost ones. What guests
 * have says nothing about that.
 */
const isDatabaseBlank = Effect.gen(function* () {
  const known = yield* first(
    `SELECT 1 FROM items WHERE workspace_id = ${OWNER}
     UNION ALL SELECT 1 FROM blobs WHERE ${isOwners("r2_key")} LIMIT 1`,
  );
  if (known) return false;
  const { objects } = yield* inBucket((bucket) => bucket.list({ prefix: BLOBS, limit: 1 }));
  return objects.length > 0;
});

/** What the scheduled work last reported, for the management UI. */
export const getMaintenanceState = Effect.fn("getMaintenanceState")(function* () {
  const rows = yield* all<{ key: string; value: string }>(
    "SELECT key, value FROM system_state WHERE key IN (?1, ?2, ?3)",
    LAST_RUN,
    CLEANUP_PROBLEM,
    CLEANUP_STARTED,
  );
  const state = new Map(rows.map((row) => [row.key, row.value]));
  const started = state.get(CLEANUP_STARTED);
  const wasStopped =
    started !== undefined &&
    (yield* Clock.currentTimeMillis) - Date.parse(started) > LONGEST_CLEANUP_MS;
  const cleanupProblem = (state.get(CLEANUP_PROBLEM) ??
    (wasStopped ? "FAILED" : null)) as CleanupProblem | null;
  return {
    lastMaintenanceAt: state.get(LAST_RUN) ?? null,
    cleanupProblem,
    ...(cleanupProblem === "FAILED" && started && { cleanupFailedSince: started }),
  };
});

/**
 * Starts over and returns the ID that every later step has to give. Conflicts are forgotten in the
 * same transaction, because they are what keeps an earlier rebuild, which may still be running,
 * from sharing the wrong content. From here on, that one changes nothing. A cleanup stops as well,
 * and the site stays closed until this rebuild has finished, whatever an earlier one achieved.
 */
export const startRebuild = Effect.gen(function* () {
  const rebuild = crypto.randomUUID();
  yield* batch([
    setState(REBUILD_RUN, rebuild),
    [
      "DELETE FROM system_state WHERE key IN (?1, ?2, ?3)",
      CLEANUP_RUN,
      GUEST_CLEANUP_RUN,
      REBUILT_AT,
    ],
    [FORGET_CONFLICTS],
  ]);
  return rebuild;
});

/**
 * A finished rebuild answers the last complaint. The next cleanup checks again. The owner can
 * withdraw something until the very end, so the transaction itself makes sure that the journal has
 * all of that.
 */
export const finishRebuild = Effect.fn("finishRebuild")(function* (rebuild: string) {
  yield* rebuildBatch(rebuild, [
    ["DELETE FROM system_state WHERE key IN (?1, ?2)", CLEANUP_PROBLEM, CLEANUP_STARTED],
    // Without ELSE, the value is NULL, which fails NOT NULL and rolls back.
    [
      `INSERT INTO system_state (key, value)
       VALUES (?1, CASE WHEN ${PENDING_WITHDRAWALS} = 0 THEN ?2 END)
       ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
      REBUILT_AT,
      yield* now,
    ],
    // Gives up its ID. The hourly job can still tell that there was a rebuild meanwhile.
    setState(REBUILD_RUN, crypto.randomUUID()),
  ]).pipe(
    Effect.tapError(confirmWithdrawals),
    // What was pending may have been recorded since, and then nothing is in the way any more.
    Effect.retry({ times: 1, while: (error) => error._tag === "SqlError" }),
  );
});

export const clearCleanupProblem = writeState(CLEANUP_PROBLEM, null);
