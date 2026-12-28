import { expect, it } from "vitest";
import {
  countPendingJournal,
  deleteItem,
  findMissingBlobs,
  findSharedItem,
  getItem,
  getSystemStatus,
  getVersion,
  importRecord,
  publishVersion,
  purgeDeletedItems,
  putBlob,
  RETENTION_DAYS,
  rebuildStep,
  recordBackup,
  retryPendingJournal,
  setSharing,
  sweepBlobs,
} from "../src/index.ts";
import {
  actor,
  content,
  count,
  expectCode,
  publish,
  store,
  storeWithoutJournal,
  streamOf,
  upload,
  useDatabase,
} from "./helpers.ts";

useDatabase();
const DAY = 24 * 60 * 60 * 1000;
const { db, bucket } = store;

async function rebuild() {
  const missing: string[] = [];
  let cursor: string | null = null;
  do {
    const step = await rebuildStep(store, actor, cursor);
    missing.push(...step.missingFiles);
    cursor = step.nextCursor;
  } while (cursor);
  return missing;
}

async function wipeDatabase() {
  for (const table of ["version_files", "versions", "draft_files", "drafts", "items", "blobs"]) {
    await db.prepare(`DELETE FROM ${table}`).run();
  }
}

it("rejects bytes that do not match their hash", async () => {
  const bytes = new TextEncoder().encode("actual");
  await expectCode(putBlob(store, "0".repeat(64), streamOf(bytes), bytes.length), "INVALID_INPUT");
  expect(await findMissingBlobs(store, ["0".repeat(64)])).toEqual(["0".repeat(64)]);
  expect((await bucket.list({ prefix: `blobs/${"0".repeat(64)}` })).objects).toEqual([]);
});

it("stores identical files once", async () => {
  const hash = await upload("identical");
  await upload("identical");
  expect((await bucket.list({ prefix: `blobs/${hash}` })).objects).toHaveLength(1);
});

it("cleans up only old files that nothing uses", async () => {
  await publish("kept", 0, "used");
  const unused = await upload("unused");
  await bucket.put("blobs/orphan/1", "orphan");
  await sweepBlobs(store);
  expect(await findMissingBlobs(store, [unused])).toEqual([]);

  await sweepBlobs(store, Date.now() + 2 * DAY);
  expect(await findMissingBlobs(store, [unused])).toEqual([unused]);
  expect(await bucket.head("blobs/orphan/1")).toBeNull();
  const [file] = (await getVersion(store, actor, "kept", 1)).files;
  expect(await findMissingBlobs(store, [file?.sha256 ?? ""])).toEqual([]);
  expect(await rebuild()).toEqual([]);
});

it("never publishes a version whose files a simultaneous cleanup removed", async () => {
  const later = Date.now() + 2 * DAY;
  for (let round = 0; round < 10; round++) {
    const id = `race-${round}`;
    const input = { expectedVersion: 0, content: await content(id) };
    const publishing = publishVersion(store, actor, id, input);
    const [published] = await Promise.allSettled([publishing, sweepBlobs(store, later)]);
    if (published.status === "rejected") {
      expect(published.reason).toMatchObject({ code: "MISSING_BLOB" });
      expect(await count("versions", `item_id = '${id}'`)).toBe(0);
    }
  }
  const { results } = await db.prepare("SELECT r2_key FROM blobs").all<{ r2_key: string }>();
  for (const { r2_key } of results) expect(await bucket.head(r2_key), r2_key).not.toBeNull();
});

it("finishes an operation whose journal write failed, then catches up", async () => {
  const c = await content("offline");
  const result = await publishVersion(storeWithoutJournal, actor, "offline", {
    expectedVersion: 0,
    content: c,
  });
  expect(result).toMatchObject({ version: 1, journalPending: true });
  await setSharing(storeWithoutJournal, actor, "offline", {
    visibility: "link",
    expectedVersion: 1,
  });
  expect(await countPendingJournal(store)).toBe(2);
  expect(await retryPendingJournal(storeWithoutJournal)).toEqual({ failed: 2 });
  expect(await retryPendingJournal(store)).toEqual({ failed: 0 });
  expect(await countPendingJournal(store)).toBe(0);
});

it("rebuilds versions, times, sharing and deletions from an empty database", async () => {
  await publish("rebuilt", 0, "one");
  await publish("rebuilt", 1, "two");
  const shared = await setSharing(store, actor, "rebuilt", {
    visibility: "public",
    expectedVersion: 2,
  });
  await publish("withdrawn", 0, "one");
  await setSharing(store, actor, "withdrawn", { visibility: "link", expectedVersion: 1 });
  await setSharing(store, actor, "withdrawn", { visibility: "private" });
  await publish("removed", 0, "one");
  await deleteItem(store, actor, "removed", { expectedVersion: 1, expectedDraftRevision: 0 });
  const before = await Promise.all([1, 2].map((n) => getVersion(store, actor, "rebuilt", n)));

  await wipeDatabase();
  expect(await rebuild()).toEqual([]);
  expect(await rebuild()).toEqual([]); // Running it twice changes nothing.

  const after = await Promise.all([1, 2].map((n) => getVersion(store, actor, "rebuilt", n)));
  expect(after).toEqual(before);
  expect(await findSharedItem(db, { name: "rebuilt", key: null })).toMatchObject({
    version: 2,
    shareKey: shared.shareKey,
  });
  expect((await getItem(store, actor, "withdrawn")).item.visibility).toBe("private");
  await expectCode(getItem(store, actor, "removed"), "ITEM_DELETED");
  await expectCode(publish("removed", 1, "back"), "ITEM_DELETED");
  expect(await countPendingJournal(store)).toBe(0);
});

it("does not bring back what was withdrawn after the restore point", async () => {
  await publish("rewound", 0, "one");
  await setSharing(store, actor, "rewound", { visibility: "link", expectedVersion: 1 });
  await publish("rewound-gone", 0, "one");
  const snapshot = await db
    .prepare(
      "SELECT id, visibility, public_id, sharing_revision, deleted_at FROM items WHERE id LIKE 'rewound%'",
    )
    .all<{
      id: string;
      visibility: string;
      public_id: string | null;
      sharing_revision: number;
      deleted_at: string | null;
    }>();

  await setSharing(store, actor, "rewound", { visibility: "private" });
  await publish("rewound", 1, "two");
  await deleteItem(store, actor, "rewound-gone", { expectedVersion: 1, expectedDraftRevision: 0 });

  // Put D1 back to the snapshot, as a point-in-time restore would.
  await db.prepare("DELETE FROM version_files WHERE item_id = 'rewound' AND version = 2").run();
  await db.prepare("DELETE FROM versions WHERE item_id = 'rewound' AND version = 2").run();
  for (const row of snapshot.results) {
    await db
      .prepare(
        `UPDATE items SET visibility = ?2, sharing_revision = ?3, sharing_journaled = ?3,
           deleted_at = ?4, public_id = ?5, tombstoned_at = NULL, latest_version = 1
         WHERE id = ?1`,
      )
      .bind(row.id, row.visibility, row.sharing_revision, row.deleted_at, row.public_id)
      .run();
  }
  await rebuild();
  expect((await getItem(store, actor, "rewound")).item).toMatchObject({
    visibility: "private",
    latestVersion: 2,
  });
  await expectCode(getItem(store, actor, "rewound-gone"), "ITEM_DELETED");
});

it("reports files that are missing from R2", async () => {
  await publish("damaged", 0, "damaged bytes");
  const [file] = (await getVersion(store, actor, "damaged", 1)).files;
  const listed = await bucket.list({ prefix: `blobs/${file?.sha256}` });
  await bucket.delete(listed.objects.map((object) => object.key));
  expect(await rebuild()).toEqual([file?.sha256]);
  await deleteItem(store, actor, "damaged", { expectedVersion: 1, expectedDraftRevision: 0 });
  expect(await rebuild()).toEqual([]);
});

it("purges deleted content after the retention period and keeps the ID reserved", async () => {
  await publish("purged", 0, "purge me");
  const [file] = (await getVersion(store, actor, "purged", 1)).files;
  await deleteItem(store, actor, "purged", { expectedVersion: 1, expectedDraftRevision: 0 });
  await purgeDeletedItems(store);
  expect(await count("versions", "item_id = 'purged'")).toBe(1);

  const later = Date.now() + (RETENTION_DAYS + 1) * DAY;
  await purgeDeletedItems(store, later);
  await sweepBlobs(store, later);
  expect(await count("versions", "item_id = 'purged'")).toBe(0);
  expect(await findMissingBlobs(store, [file?.sha256 ?? ""])).toHaveLength(1);
  expect((await bucket.list({ prefix: "journal/versions/purged/" })).objects).toEqual([]);
  expect(await bucket.head("journal/deletions/purged.json")).not.toBeNull();
  await expectCode(publish("purged", 0, "again"), "ITEM_DELETED");
});

it("imports exported records without trusting their storage keys", async () => {
  await publish("exported", 0, "exported bytes");
  const detail = await getVersion(store, actor, "exported", 1);
  const { itemId: _, ...rest } = detail;
  const files = detail.files.map((f) => ({ ...f, r2Key: "blobs/elsewhere" }));
  const base = { schemaVersion: 1 as const, itemId: "imported" };
  await importRecord(store, actor, { ...base, ...rest, type: "version", files });
  await importRecord(store, actor, {
    ...base,
    type: "sharing",
    revision: 4,
    visibility: "link",
    publicId: "imported-original",
  });
  expect(await getVersion(store, actor, "imported", 1)).toEqual({ ...detail, itemId: "imported" });
  expect(await findSharedItem(db, { name: "imported-original", key: null })).toMatchObject({
    version: 1,
    publishedAt: detail.publishedAt,
  });
  expect(await bucket.head("journal/sharing/imported/00000004.json")).not.toBeNull();
  expect(await rebuild()).toEqual([]);
});

it("reports totals and the last backup", async () => {
  expect((await getSystemStatus(store)).lastBackupAt).toBeNull();
  await recordBackup(store);
  const status = await getSystemStatus(store);
  expect(status.lastBackupAt).toMatch(/Z$/);
  expect(status.items).toBeGreaterThan(0);
  expect(status.storedBytes).toBeGreaterThan(0);
});
