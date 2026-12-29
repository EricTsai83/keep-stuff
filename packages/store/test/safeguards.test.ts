import { expect, it } from "vitest";
import {
  actor,
  count,
  interrupted,
  publish,
  rebuild,
  store,
  takeSnapshot,
  upload,
  useDatabase,
  wipeDatabase,
} from "./helpers.ts";
import {
  deleteItem,
  getItem,
  getVersion,
  importRecord,
  purgeDeletedItems,
  RETENTION_DAYS,
  rebuildStep,
  runDailyMaintenance,
  runHourlyMaintenance,
  setSharing,
} from "./promised.ts";

/** Cleaning up and rebuilding must not trust records that are odd, or states that are over. */

useDatabase();
const DAY = 24 * 60 * 60 * 1000;
const { db, bucket } = store;
const inDays = (days: number) => Date.now() + days * DAY;

const visibilityOf = async (itemId: string) =>
  (await getItem(store, actor, itemId)).item.visibility;
const share = (itemId: string) =>
  setSharing(store, actor, itemId, { visibility: "public", expectedVersion: 1 });
const withdraw = (itemId: string) => setSharing(store, actor, itemId, { visibility: "private" });
const filesLeft = async () => (await bucket.list({ prefix: "blobs/" })).objects.length;
const listing = (prefix: string) => (options: unknown) =>
  (options as R2ListOptions).prefix === prefix;

/** Gives a record another name or none of its marks, as repairs by hand do. */
async function copyRecord(from: string, to: string) {
  const text = (await (await bucket.get(from))?.text()) ?? "";
  await bucket.delete(from);
  await bucket.put(to, text);
}

it("keeps the files of a deleted item for as long as promised, also after a rebuild", async () => {
  await publish("a", 0, "one");
  await deleteItem(store, actor, "a", { expectedVersion: 1, expectedDraftRevision: 0 });
  await wipeDatabase();
  expect(await rebuild()).toEqual({ missing: [], conflicts: [] });
  expect(await runDailyMaintenance(store, inDays(2))).toMatchObject({ purged: 0, removed: 0 });
  expect(await filesLeft()).toBe(1);
  await expect(getItem(store, actor, "a")).rejects.toMatchObject({ _tag: "ITEM_DELETED" });
  const last = await runDailyMaintenance(store, inDays(RETENTION_DAYS + 2));
  expect(last).toMatchObject({ purged: 1, removed: 1, problem: null });
  expect(await count("versions")).toBe(0);
});

it("reads the records that do not show in a listing which version they are", async () => {
  const record = "journal/versions/a/00000001.json";
  await publish("a", 0, "one");
  await publish("same", 0, "same");
  await copyRecord("journal/versions/same/00000001.json", "journal/versions/same/00000001.json");
  const goBack = await takeSnapshot();
  await wipeDatabase();
  await bucket.delete(record);
  await publish("a", 0, "another one");
  await copyRecord(record, record);
  await goBack();
  expect(await runDailyMaintenance(store, inDays(2))).toMatchObject({
    problem: "DATABASE_BEHIND",
    removed: 0,
  });
  expect((await rebuild()).conflicts).toEqual(["a v1"]);
  // One that was confirmed says so from now on.
  const { objects } = await bucket.list({
    prefix: "journal/versions/same/",
    include: ["customMetadata"],
  });
  expect(objects[0]?.customMetadata?.mark).toBeTruthy();
});

it.each([
  ["journal/versions/a/00000001.json", "journal/versions/a/1.json.bak"],
  ["journal/sharing/a/00000002.json", "journal/sharing/a.json"],
  ["journal/sharing/a/00000002.json", "journal/sharing/a/latest.json"],
])("erases nothing and does not rebuild while %s is called %s", async (from, to) => {
  await publish("a", 0, "one");
  await share("a");
  const goBack = await takeSnapshot();
  await withdraw("a");
  await copyRecord(from, to);
  await goBack();
  expect(await runDailyMaintenance(store, inDays(2))).toMatchObject({
    problem: "DATABASE_BEHIND",
    removed: 0,
  });
  await expect(rebuild()).rejects.toThrow("is not readable");
});

it("does not finish a rebuild over sharing records that disappear while it reads them", async () => {
  await publish("a", 0, "one");
  await share("a");
  const vanishing = interrupted("list", "after", listing("journal/sharing/"), () =>
    bucket.delete("journal/sharing/a/00000001.json"),
  );
  const run = async () => {
    let cursor: string | null = null;
    do cursor = (await rebuildStep(vanishing, actor, cursor)).nextCursor;
    while (cursor);
  };
  await expect(run()).rejects.toMatchObject({ _tag: "UNAVAILABLE" });
});

it("goes by the number of a sharing record, however many digits it has", async () => {
  await publish("a", 0, "one");
  const record = { schemaVersion: 1 as const, type: "sharing" as const, itemId: "a" };
  await importRecord(store, actor, {
    ...record,
    revision: 99_999_999,
    visibility: "public",
    publicId: "key",
  });
  expect((await withdraw("a")).journalPending).toBe(false);
  await wipeDatabase();
  await rebuild();
  expect(await visibilityOf("a")).toBe("private");
});

it("keeps a withdrawal that is made and recorded during an import", async () => {
  await publish("a", 0, "one");
  const overtaken = interrupted("list", "after", listing("journal/sharing/a/"), () =>
    withdraw("a"),
  );
  await importRecord(overtaken, actor, {
    schemaVersion: 1,
    type: "sharing",
    itemId: "a",
    revision: 3,
    visibility: "public",
    publicId: "key",
  });
  expect(await visibilityOf("a")).toBe("private");
  await wipeDatabase();
  await rebuild();
  expect(await visibilityOf("a")).toBe("private");
});

it("does not call an item purged when a rebuild stopped that", async () => {
  await publish("a", 0, "one");
  await deleteItem(store, actor, "a", { expectedVersion: 1, expectedDraftRevision: 0 });
  const overtaken = interrupted(
    "delete",
    "after",
    (keys) => String(keys).startsWith("journal/versions/a/"),
    () => rebuildStep(store, actor, null),
  );
  const purge = purgeDeletedItems(overtaken, inDays(RETENTION_DAYS + 1));
  await expect(purge).rejects.toThrow("while the cleanup was running");
  expect(await count("items", "purged_at IS NOT NULL")).toBe(0);
});

it("keeps the files of the version that a deleted item had in the journal", async () => {
  await publish("a", 0, "old");
  await wipeDatabase();
  await publish("a", 0, "new");
  await deleteItem(store, actor, "a", { expectedVersion: 1, expectedDraftRevision: 0 });
  await rebuild();
  // Nothing is wrong that the owner could settle, so there is no warning either.
  const early = await runDailyMaintenance(store, inDays(2));
  expect(early).toEqual({ purged: 0, removed: 0, problem: null });
  expect(await filesLeft()).toBe(2);
  const last = await runDailyMaintenance(store, inDays(RETENTION_DAYS + 2));
  expect(last).toMatchObject({ purged: 1, removed: 0 });
  const next = await runDailyMaintenance(store, inDays(RETENTION_DAYS + 3));
  expect(next).toMatchObject({ purged: 0, removed: 2 });
});

it("does not hold up the cleanup for a deleted item whose record has no mark", async () => {
  const record = "journal/versions/a/00000001.json";
  await publish("a", 0, "one");
  await copyRecord(record, record);
  await deleteItem(store, actor, "a", { expectedVersion: 1, expectedDraftRevision: 0 });
  await upload("unused");
  expect(await runDailyMaintenance(store, inDays(2))).toMatchObject({ removed: 1 });
});

it("neither rebuilds nor erases next to records of a kind that it does not know", async () => {
  await publish("a", 0, "one");
  await share("a");
  await withdraw("a");
  await copyRecord("journal/sharing/a/00000002.json", "journal/withdrawals/a/00000002.json");
  await expect(rebuild()).rejects.toThrow("journal/withdrawals/ is not readable");
  expect(await runDailyMaintenance(store, inDays(2))).toMatchObject({ problem: "DATABASE_BEHIND" });
});

it("takes no version whose number would be sorted before the ones that it follows", async () => {
  await publish("a", 0, "one");
  const detail = await getVersion(store, actor, "a", 1);
  const record = { schemaVersion: 1 as const, type: "version" as const, ...detail };
  const late = importRecord(store, actor, { ...record, itemId: "b", version: 100_000_000 });
  await expect(late).rejects.toMatchObject({ _tag: "INVALID_INPUT" });
  const text = JSON.stringify({ ...record, version: 100_000_000 });
  await bucket.put("journal/versions/a/100000000.json", text);
  await expect(rebuild()).rejects.toThrow("is not readable");
});

it.each(["with", "without"])(
  "notices that the journal has another decision with the same number, %s a mark",
  async (mark) => {
    const record = "journal/sharing/a/00000002.json";
    await publish("a", 0, "one");
    await share("a");
    const goBack = await takeSnapshot();
    await setSharing(store, actor, "a", { visibility: "link", expectedVersion: 1 });
    const linked = await takeSnapshot();
    await bucket.delete(record);
    await goBack();
    await withdraw("a");
    if (mark === "without") await copyRecord(record, record);
    expect(await runHourlyMaintenance(store)).toMatchObject({ state: "current" });
    await linked();
    expect(await runHourlyMaintenance(store)).toMatchObject({ state: "behind" });
    await rebuild();
    expect(await visibilityOf("a")).toBe("private");
    expect(await runHourlyMaintenance(store)).toMatchObject({ state: "current" });
  },
);

it("does not take a withdrawal for another one because its record still names the key", async () => {
  const record = "journal/sharing/a/00000002.json";
  await publish("a", 0, "one");
  await share("a");
  await withdraw("a");
  const text = (await (await bucket.get(record))?.text()) ?? "";
  await bucket.put(record, JSON.stringify({ ...JSON.parse(text), publicId: "old-key" }));
  expect(await runHourlyMaintenance(store)).toMatchObject({ state: "current" });
});

it("lets no cleanup that was replaced say that a file is lost", async () => {
  await publish("a", 0, "one");
  const [file] = (await bucket.list({ prefix: "blobs/" })).objects;
  const body = await (await bucket.get(file?.key ?? ""))?.arrayBuffer();
  await bucket.delete(file?.key ?? "");
  const overtaken = interrupted("list", "after", listing("blobs/"), async () => {
    await bucket.put(file?.key ?? "", body ?? "");
    await rebuild();
  });
  await expect(runDailyMaintenance(overtaken, inDays(2))).rejects.toThrow("while the cleanup");
  expect(await count("blobs", "missing_since IS NOT NULL")).toBe(0);
});

it("lets no rebuild that was replaced say that a file is lost", async () => {
  await publish("a", 0, "one");
  const { objects } = await bucket.list({ prefix: "blobs/" });
  const key = objects[0]?.key ?? "";
  const bytes = await (await bucket.get(key))?.arrayBuffer();
  await bucket.delete(key);
  let cursor: string | null = null;
  do cursor = (await rebuildStep(store, actor, cursor)).nextCursor;
  while (cursor && !cursor.startsWith("files"));
  const overtaken = interrupted("list", "after", listing("blobs/"), async () => {
    await bucket.put(key, bytes ?? "");
    await rebuild();
  });
  // Only a file that was there for a while can be lost.
  await db.prepare("UPDATE blobs SET created_at = '2026-01-01T00:00:00.000Z'").run();
  const step = rebuildStep(overtaken, actor, cursor);
  await expect(step).rejects.toMatchObject({ _tag: "VERSION_CONFLICT" });
  expect(await count("blobs", "missing_since IS NOT NULL")).toBe(0);
});
