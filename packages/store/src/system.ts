import type { SystemStatus } from "@keepstuff/core";
import { countPendingJournal } from "./journal.ts";
import { now, type Store } from "./store.ts";

const LAST_BACKUP = "last_backup_at";

export async function recordBackup({ db }: Store): Promise<void> {
  await db
    .prepare(
      `INSERT INTO system_state (key, value) VALUES (?1, ?2)
       ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
    )
    .bind(LAST_BACKUP, now())
    .run();
}

export async function getSystemStatus(store: Store): Promise<Omit<SystemStatus, "maintenance">> {
  const [totals, pendingRecords] = await Promise.all([
    store.db
      .prepare(
        `SELECT (SELECT COUNT(*) FROM items WHERE deleted_at IS NULL) AS items,
                (SELECT COUNT(*) FROM versions) AS versions,
                (SELECT COALESCE(SUM(size), 0) FROM blobs) AS storedBytes,
                (SELECT value FROM system_state WHERE key = ?1) AS lastBackupAt`,
      )
      .bind(LAST_BACKUP)
      .first<Omit<SystemStatus, "maintenance" | "pendingRecords">>(),
    countPendingJournal(store),
  ]);
  return {
    items: totals?.items ?? 0,
    versions: totals?.versions ?? 0,
    storedBytes: totals?.storedBytes ?? 0,
    lastBackupAt: totals?.lastBackupAt ?? null,
    pendingRecords,
  };
}
