import { beforeEach, expect, it } from "vitest";
import {
  actor,
  content,
  failingStore,
  interruptedQuery,
  publish,
  rebuild,
  store,
  takeSnapshot,
  useDatabase,
  wipeDatabase,
} from "./helpers.ts";
import {
  countPendingJournal,
  findSharedItem,
  getItem,
  getSharingRecord,
  importRecord,
  runHourlyMaintenance,
  saveDraft,
  setSharing,
} from "./promised.ts";

/** The number of a decision about sharing does not tell which one it is, nor that R2 has it. */

useDatabase();
const { db, bucket } = store;

beforeEach(async () => {
  await wipeDatabase();
  await db.prepare("DELETE FROM system_state").run();
  const { objects } = await bucket.list();
  if (objects.length > 0) await bucket.delete(objects.map(({ key }) => key));
  await publish("a", 0, "one");
});

const visibilityOf = async (itemId: string) =>
  (await getItem(store, actor, itemId)).item.visibility;
const share = (visibility: "link" | "public", expectedVersion = 1, to = store) =>
  setSharing(to, actor, "a", { visibility, expectedVersion });
const withdraw = (itemId = "a", to = store) =>
  setSharing(to, actor, itemId, { visibility: "private" });
const recordKey = (revision: number) => `journal/sharing/a/0000000${revision}.json`;
const offline = failingStore("list", (key) => key.startsWith("journal/sharing/"));

/**
 * Lets D1 and the journal tell two histories that only have the first version in common. In both,
 * the second decision about sharing is about a version 2 of their own.
 */
async function splitHistory(later: "link" | "private") {
  const onlyFirst = await takeSnapshot();
  await publish("a", 1, "old");
  const { shareKey: oldKey } = await share("link", 2);
  await share("public", 2);
  const oldHistory = await takeSnapshot();
  await bucket.delete([recordKey(1), recordKey(2), "journal/versions/a/00000002.json"]);
  await onlyFirst();
  await rebuild();
  await publish("a", 1, "new");
  await share("public", 2);
  await (later === "private" ? withdraw() : share(later, 2));
  await oldHistory();
  return oldKey;
}

it.each(["link", "private"] as const)(
  "closes an item with a conflict if another decision with the same number was %s",
  async (later) => {
    const oldKey = await splitHistory(later);
    expect((await rebuild()).conflicts).toEqual(["a v2"]);
    expect(await visibilityOf("a")).toBe("private");
    expect(await findSharedItem(db, { name: oldKey ?? "", key: null })).toBeNull();
    // Only the version waits, because the journal has another one.
    expect(await countPendingJournal(store)).toBe(1);
    // It is a decision of its own, which the next rebuild finds and leaves alone.
    const record = await getSharingRecord(store, actor, "a");
    expect(record).toMatchObject({ visibility: "private", revision: 3 });
    await rebuild();
    expect(await getSharingRecord(store, actor, "a")).toEqual(record);
  },
);

it("records a withdrawal again that R2 has lost, when a backup brings the same one", async () => {
  await share("public");
  await withdraw();
  const record = await getSharingRecord(store, actor, "a");
  if (!record) throw new Error("There is no record");
  await bucket.delete(recordKey(2));
  await importRecord(store, actor, record);
  await wipeDatabase();
  await rebuild();
  expect(await visibilityOf("a")).toBe("private");
});

it("records a withdrawal from a backup before D1 knows the item", async () => {
  await share("public");
  await withdraw();
  const record = await getSharingRecord(store, actor, "a");
  if (!record) throw new Error("There is no record");
  await bucket.delete(recordKey(2));
  await wipeDatabase();
  await importRecord(store, actor, record);
  await rebuild();
  expect(await visibilityOf("a")).toBe("private");
});

it("does not say that it shares an item of which it has no version", async () => {
  const record = { schemaVersion: 1 as const, type: "sharing" as const, revision: 1 };
  const shared = { ...record, visibility: "public" as const, publicId: "abcdefgh12345678" };
  const nowhere = importRecord(store, actor, { ...shared, itemId: "b" });
  await expect(nowhere).rejects.toMatchObject({ _tag: "INVALID_INPUT" });
  await saveDraft(store, actor, "b", {
    expectedRevision: 0,
    baseVersion: 0,
    content: await content("draft"),
  });
  const draftOnly = importRecord(store, actor, { ...shared, itemId: "b" });
  await expect(draftOnly).rejects.toMatchObject({ _tag: "INVALID_INPUT" });
  // Nothing is left to withdraw, and nothing holds up the item later.
  const withdrawn = { ...record, visibility: "private" as const, publicId: null };
  await importRecord(store, actor, { ...withdrawn, itemId: "c" });
  expect((await bucket.list({ prefix: "journal/sharing/c/" })).objects).toEqual([]);
});

it("asks to check first when another link was made in the meantime", async () => {
  const goBack = await takeSnapshot();
  const { shareKey: first } = await share("link");
  await goBack();
  const { shareKey: second } = await share("link", 1, offline);
  expect(second).not.toBe(first);
  // The rebuild drops the second one, which has the same number and is just as visible.
  const overtaken = interruptedQuery("after", "FROM items", rebuild);
  const late = share("public", 1, overtaken);
  await expect(late).rejects.toMatchObject({ _tag: "VERSION_CONFLICT" });
});

it("does not call a decision recorded that was dropped because the journal is ahead", async () => {
  await share("link");
  const goBack = await takeSnapshot();
  await withdraw();
  await goBack();
  // The hourly job drops it before the request itself comes to that.
  const overtaken = interruptedQuery("after", "UPDATE items", () => runHourlyMaintenance(store));
  expect(await share("public", 1, overtaken)).toMatchObject({ journalPending: true });
  expect(await share("public")).toMatchObject({ visibility: "public", journalPending: true });
  await rebuild();
  expect(await visibilityOf("a")).toBe("private");
  await share("public");
  expect(await share("public")).toMatchObject({ visibility: "public", journalPending: false });
});

it("does not take the record of another item for a withdrawal of this one", async () => {
  await share("public");
  const record = { schemaVersion: 1, type: "sharing", itemId: "b", revision: 2 };
  const text = JSON.stringify({ ...record, visibility: "private", publicId: null });
  await bucket.put(recordKey(2), text);
  expect(await withdraw()).toMatchObject({ visibility: "private", journalPending: false });
  await wipeDatabase();
  await rebuild();
  expect(await visibilityOf("a")).toBe("private");
});
