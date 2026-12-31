import type { SystemStatus } from "@keepstuff/core";
import * as Effect from "effect/Effect";
import { DAMAGED_ITEMS } from "./blobs.ts";
import { first } from "./database.ts";
import { isOwners } from "./files.ts";
import { countPendingJournal } from "./journal.ts";
import { getMaintenanceState, LAST_BACKUP } from "./maintenance.ts";
import { now, OWNER } from "./state.ts";
import { writeState } from "./system-state.ts";

export const recordBackup = Effect.fn("recordBackup")(function* () {
  yield* writeState(LAST_BACKUP, yield* now);
});

/** What the owner has. The guests are counted in trials.ts. */
export const getSystemStatus = Effect.fn("getSystemStatus")(function* () {
  const totals = first<{
    items: number;
    versions: number;
    storedBytes: number;
    missingFiles: number;
    damagedItems: string;
    lastBackupAt: string | null;
  }>(
    `SELECT (SELECT COUNT(*) FROM items
             WHERE workspace_id = ${OWNER} AND deleted_at IS NULL) AS items,
            (SELECT COUNT(*) FROM versions WHERE workspace_id = ${OWNER}) AS versions,
            (SELECT COALESCE(SUM(size), 0) FROM blobs WHERE ${isOwners("r2_key")}) AS storedBytes,
            (SELECT COUNT(DISTINCT sha256) FROM (${DAMAGED_ITEMS})) AS missingFiles,
            (SELECT json_group_array(item_id) FROM (
               SELECT DISTINCT item_id FROM (${DAMAGED_ITEMS}) ORDER BY item_id LIMIT 20)
            ) AS damagedItems,
            (SELECT value FROM system_state WHERE key = ?1) AS lastBackupAt`,
    LAST_BACKUP,
  );
  const [row, pendingRecords, maintenance] = yield* Effect.all(
    [totals, countPendingJournal(), getMaintenanceState()],
    { concurrency: "unbounded" },
  );
  return {
    items: row?.items ?? 0,
    versions: row?.versions ?? 0,
    storedBytes: row?.storedBytes ?? 0,
    missingFiles: row?.missingFiles ?? 0,
    damagedItems: JSON.parse(row?.damagedItems ?? "[]"),
    lastBackupAt: row?.lastBackupAt ?? null,
    pendingRecords,
    ...maintenance,
  } satisfies Omit<SystemStatus, "maintenance">;
});
