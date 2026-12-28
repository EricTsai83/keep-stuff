import { sweepBlobs } from "./blobs.ts";
import { purgeDeletedItems } from "./deletion.ts";
import { retryPendingJournal } from "./journal.ts";
import type { Store } from "./store.ts";

export function runHourlyMaintenance(store: Store) {
  return retryPendingJournal(store);
}

export async function runDailyMaintenance(store: Store) {
  const purged = await purgeDeletedItems(store);
  const { removed } = await sweepBlobs(store);
  return { purged, removed };
}
