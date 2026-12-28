import type { CleanupProblem } from "@keepstuff/core";
import { BLOB_PREFIX, sweepBlobs } from "./blobs.ts";
import { purgeDeletedItems } from "./deletion.ts";
import {
  applyRevocations,
  countPendingJournal,
  countUnknownRecords,
  markLostRecords,
  retryPendingJournal,
} from "./journal.ts";
import { now, type Store } from "./store.ts";

const LAST_RUN = "last_maintenance_at";
const CLEANUP_PROBLEM = "cleanup_problem";
const CLEANUP_RUN = "cleanup_run";
/** `pnpm release` reads this before it opens the site again. See scripts/production.ts. */
const REBUILT_AT = "rebuilt_at";

export async function runHourlyMaintenance(store: Store) {
  const { failed } = await retryPendingJournal(store);
  await writeState(store, LAST_RUN, now());
  let cursor: string | undefined;
  do {
    cursor = (await applyRevocations(store, cursor)).cursor;
  } while (cursor);

  // Someone who opens the site without a rebuild should not have to wait a day for the warning.
  const state = await compareWithJournal(store, failed);
  if (state === "behind") await writeState(store, CLEANUP_PROBLEM, "DATABASE_BEHIND");
  if (state === "current") {
    await forgetConflicts(store);
    const { cleanupProblem } = await getMaintenanceState(store);
    if (cleanupProblem === "DATABASE_BEHIND") await clearCleanupProblem(store);
  }
  return { failed, state };
}

/**
 * Erases what is no longer needed. This is the only work that destroys files, so it first makes
 * sure that D1 can be trusted to know which files are needed.
 */
export async function runDailyMaintenance(store: Store, at = Date.now()) {
  const nothing = { purged: 0, removed: 0 };
  let problem: CleanupProblem | null = "FAILED";
  try {
    // Restoring D1 takes this back as well. A cleanup that is under way then notices, instead of
    // erasing the files of versions that D1 has just forgotten. So it comes before the comparison.
    const cleanupRun = crypto.randomUUID();
    await writeState(store, CLEANUP_RUN, cleanupRun);
    const confirm = async () => {
      if ((await readState(store, CLEANUP_RUN)) === cleanupRun) return;
      throw new Error("The database was restored while the cleanup was running");
    };
    const { failed: unwritten } = await retryPendingJournal(store);
    const state = await compareWithJournal(store, unwritten);
    if (state !== "current") {
      problem = state === "behind" ? "DATABASE_BEHIND" : null;
      return { problem, ...nothing };
    }
    const { purged, failed } = await purgeDeletedItems(store, at, confirm);
    const { removed } = await sweepBlobs(store, at, confirm);
    const lostRecords = await markLostRecords(store);
    if (lostRecords > 0) console.error({ event: "journal_records_lost", lostRecords });
    if (failed === 0) problem = null;
    return { problem, purged, removed };
  } finally {
    await writeState(store, CLEANUP_PROBLEM, problem);
  }
}

/** Tells whether D1 knows everything the journal does, after an attempt to write what is pending. */
async function compareWithJournal(store: Store, unwritten: number) {
  // A version that waits to be journaled looks just like one that D1 has forgotten. If there are
  // too many for one run, the next ones go on, and cleaning up can wait.
  if (unwritten === 0 && (await countPendingJournal(store)) > 0) return "waiting";
  let unknownRecords = await countUnknownRecords(store);
  // A publish that was just being confirmed looks the same for a moment.
  if (unknownRecords > 0) unknownRecords = await countUnknownRecords(store);
  if (unknownRecords === 0 && !(await isDatabaseBlank(store))) return "current";
  console.error({ event: "database_behind", unknownRecords });
  return "behind";
}

/** While the journal agrees with D1, no item has a conflict. A rebuild finds them again. */
export const forgetConflicts = ({ db }: Store) =>
  db.prepare("UPDATE items SET has_conflict = 0 WHERE has_conflict = 1").run();

/** Drafts leave no journal records. Without any item, files can only belong to lost ones. */
async function isDatabaseBlank({ db, bucket }: Store): Promise<boolean> {
  const row = await db.prepare("SELECT 1 FROM items UNION ALL SELECT 1 FROM blobs LIMIT 1").first();
  if (row) return false;
  const { objects } = await bucket.list({ prefix: BLOB_PREFIX, limit: 1 });
  return objects.length > 0;
}

/** What the scheduled work last reported, for the management UI. */
export async function getMaintenanceState({ db }: Store): Promise<{
  lastMaintenanceAt: string | null;
  cleanupProblem: CleanupProblem | null;
}> {
  const { results } = await db
    .prepare("SELECT key, value FROM system_state WHERE key IN (?1, ?2)")
    .bind(LAST_RUN, CLEANUP_PROBLEM)
    .all<{ key: string; value: string }>();
  const state = new Map(results.map((row) => [row.key, row.value]));
  return {
    lastMaintenanceAt: state.get(LAST_RUN) ?? null,
    cleanupProblem: (state.get(CLEANUP_PROBLEM) ?? null) as CleanupProblem | null,
  };
}

export const clearCleanupProblem = (store: Store) => writeState(store, CLEANUP_PROBLEM, null);

/** A finished rebuild answers the last complaint. The next cleanup checks again. */
export async function noteRebuild(store: Store): Promise<void> {
  await clearCleanupProblem(store);
  await writeState(store, REBUILT_AT, now());
}

const readState = async ({ db }: Store, key: string) =>
  (
    await db
      .prepare("SELECT value FROM system_state WHERE key = ?1")
      .bind(key)
      .first<{ value: string }>()
  )?.value;

function writeState({ db }: Store, key: string, value: string | null) {
  return value === null
    ? db.prepare("DELETE FROM system_state WHERE key = ?1").bind(key).run()
    : db
        .prepare(
          `INSERT INTO system_state (key, value) VALUES (?1, ?2)
           ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
        )
        .bind(key, value)
        .run();
}
