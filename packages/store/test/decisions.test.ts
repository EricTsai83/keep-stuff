import type { VersionRecord } from "@keepstuff/core";
import { beforeEach, expect, it } from "vitest";
import {
  actor,
  failingStore,
  interruptedQuery,
  publish,
  rebuild,
  store,
  takeSnapshot,
  upload,
  useDatabase,
  wipeDatabase,
} from "./helpers.ts";
import {
  countPendingJournal,
  countUnknownRecords,
  findSharedItem,
  getItem,
  getSharingRecord,
  getVersion,
  importRecord,
  runHourlyMaintenance,
  setSharing,
  withdrawForImport,
} from "./promised.ts";

/** The number of a decision about sharing does not tell which one it is, nor that R2 has it. */

useDatabase();
const { db, bucket } = store;

beforeEach(async () => {
  await publish("a", 0, "one");
});

const visibilityOf = async (itemId: string) =>
  (await getItem(store, actor, itemId)).item.visibility;
const share = (visibility: "link" | "public", expectedVersion = 1, to = store) =>
  setSharing(to, actor, "a", { visibility, expectedVersion });

it("shares nothing for an author who saw another decision than the last one", async () => {
  const seen = async () => {
    const { visibility, sharingRevision: revision } = (await getItem(store, actor, "a")).item;
    return { visibility, revision };
  };
  const shareAfter = (expectedSharing: Awaited<ReturnType<typeof seen>>) =>
    setSharing(store, actor, "a", { visibility: "public", expectedVersion: 1, expectedSharing });
  const never = await seen();
  await share("link");
  const byLink = await seen();
  await setSharing(store, actor, "a", { visibility: "private" });
  // Private again, as it was at first, but by a decision that somebody made since.
  for (const old of [never, byLink, { ...byLink, revision: byLink.revision + 1 }]) {
    await expect(shareAfter(old)).rejects.toMatchObject({ _tag: "VERSION_CONFLICT" });
    expect(await visibilityOf("a")).toBe("private");
  }
  const now = await seen();
  expect(await shareAfter(now)).toMatchObject({ visibility: "public" });
  // The same request again, whose answer got lost.
  expect(await shareAfter(now)).toMatchObject({ visibility: "public" });
});
const withdraw = (itemId = "a", to = store) =>
  setSharing(to, actor, itemId, { visibility: "private" });
async function savedDecision() {
  const record = await getSharingRecord(store, actor, "a");
  if (!record) throw new Error("There is no record");
  return record;
}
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

it.each(["1", "000000002", "00000000", "9007199254740993"])(
  "stops at a sharing record that is called %s",
  async (name) => {
    await share("public");
    const text = JSON.stringify({ ...(await savedDecision()), visibility: "private" });
    await bucket.put(`journal/sharing/a/${name}.json`, text);
    await expect(rebuild()).rejects.toThrow("is not readable");
    expect(await countUnknownRecords(store)).toBe(1);
  },
);

it("does not confirm a share that a withdrawal has overtaken", async () => {
  // The first read of the item, its change, the second read, and the writing.
  for (const [when, sql, skipped] of [
    ["after", "UPDATE items", 0],
    ["after", "FROM items", 1],
  ] as const) {
    const nothing = async () => {};
    const events = [...Array.from({ length: skipped }, () => nothing), () => withdraw()];
    const overtaken = interruptedQuery(when, sql, ...events);
    const late = share("public", 1, overtaken);
    await expect(late).rejects.toMatchObject({ _tag: "VERSION_CONFLICT" });
    expect(await visibilityOf("a")).toBe("private");
  }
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

it.each(["lost", "there"])(
  "shares no version of an import that is withdrawn, although the journal does, with D1 %s",
  async (d1) => {
    await share("public");
    const onlyFirst = await takeSnapshot();
    await publish("a", 1, "second");
    // The version records are gone, and only a backup has them. The one about sharing survived.
    const records: VersionRecord[] = [];
    for (const { key } of (await bucket.list({ prefix: "journal/versions/a/" })).objects) {
      records.push((await (await bucket.get(key))?.json<VersionRecord>()) as VersionRecord);
      await bucket.delete(key);
    }
    await (d1 === "lost" ? wipeDatabase() : onlyFirst());
    for (const text of ["one", "second"]) await upload(text);
    for (const record of records) await importRecord(store, actor, record);
    expect(await countPendingJournal(store)).toBe(0);
    await wipeDatabase();
    await rebuild();
    const { item } = await getItem(store, actor, "a");
    expect(item).toMatchObject({ visibility: "private", latestVersion: 2 });
  },
);

it("withdraws what only the journal knows to be shared, as often as it is asked", async () => {
  const unshared = await takeSnapshot();
  await share("link");
  await share("public");
  await unshared();
  expect(await visibilityOf("a")).toBe("private");
  await withdrawForImport(store, actor, "a");
  await withdrawForImport(store, actor, "a");
  await wipeDatabase();
  await rebuild();
  expect(await visibilityOf("a")).toBe("private");
});

it("adds nothing before a withdrawal is in the journal", async () => {
  await share("public");
  await expect(withdrawForImport(offline, actor, "a")).rejects.toMatchObject({
    _tag: "UNAVAILABLE",
  });
  expect(await visibilityOf("a")).toBe("private");
  // Of an item that nobody ever shared, there is nothing to record.
  await withdrawForImport(store, actor, "new");
  expect((await bucket.list({ prefix: "journal/sharing/new/" })).objects).toEqual([]);
});

it("revives no withdrawn link when D1, the journal and a backup differ about one number", async () => {
  const { shareKey } = await share("link");
  const onlyFirst = await takeSnapshot();
  await share("public");
  const shared = await savedDecision();
  await onlyFirst();
  await bucket.delete(recordKey(2));
  await withdraw();
  await bucket.put(recordKey(2), JSON.stringify(shared));
  await withdrawForImport(store, actor, "a");
  expect(await visibilityOf("a")).toBe("private");
  await wipeDatabase();
  await rebuild();
  expect(await visibilityOf("a")).toBe("private");
  expect(await findSharedItem(db, { name: "", key: shareKey })).toBeNull();
});

it("adds nothing when the item was shared again since its withdrawal", async () => {
  await share("public");
  const overtaken = interruptedQuery("after", "UPDATE items", () => share("public"));
  await expect(withdrawForImport(overtaken, actor, "a")).rejects.toMatchObject({
    _tag: "UNAVAILABLE",
  });
});

it("does not confirm a share after which two others came", async () => {
  await share("link");
  const twoOthers = async () => {
    await share("link");
    await share("public");
  };
  const overtaken = interruptedQuery("after", "UPDATE items", twoOthers);
  await expect(share("public", 1, overtaken)).rejects.toMatchObject({ _tag: "VERSION_CONFLICT" });
});

it("adds nothing when the item is shared again just after its withdrawal was recorded", async () => {
  await share("public");
  const overtaken = {
    db,
    bucket: new Proxy(bucket, {
      get(target, property) {
        const value = Reflect.get(target, property);
        if (typeof value !== "function") return value;
        if (property !== "put") return value.bind(target);
        return async (...input: unknown[]) => {
          const result = await value.apply(target, input);
          await share("public");
          return result;
        };
      },
    }),
  };
  await expect(withdrawForImport(overtaken, actor, "a")).rejects.toMatchObject({
    _tag: "UNAVAILABLE",
  });
});

it("withdraws even when a backup contains only an existing version and R2 knows a later one", async () => {
  const first = {
    schemaVersion: 1 as const,
    type: "version" as const,
    ...(await getVersion(store, actor, "a", 1)),
  };
  const earlier = await takeSnapshot();
  const { shareKey } = await share("link");
  await publish("a", 1, "second");
  await share("public", 2);
  await earlier();
  await importRecord(store, actor, first);
  await importRecord(store, actor, first);
  expect(await savedDecision()).toMatchObject({
    visibility: "private",
    revision: 3,
    publicId: null,
  });
  await wipeDatabase();
  await rebuild();
  expect((await getItem(store, actor, "a")).item).toMatchObject({
    visibility: "private",
    latestVersion: 2,
    shareKey: null,
  });
  expect((await share("link", 2)).shareKey).not.toBe(shareKey);
  expect(await findSharedItem(db, { name: "a", key: shareKey })).toBeNull();
});

it("never writes the incoming version if recording the withdrawal fails", async () => {
  await share("public");
  await publish("other", 0, "new");
  const record = {
    schemaVersion: 1 as const,
    type: "version" as const,
    ...(await getVersion(store, actor, "other", 1)),
    itemId: "a",
    version: 2,
  };
  const readOnly = failingStore("put", (key) => key.startsWith("journal/sharing/"));
  await expect(importRecord(readOnly, actor, record)).rejects.toMatchObject({
    _tag: "UNAVAILABLE",
  });
  expect((await getItem(store, actor, "a")).item.latestVersion).toBe(1);
  expect(await bucket.head("journal/versions/a/00000002.json")).toBeNull();
  await importRecord(store, actor, record);
  await wipeDatabase();
  await rebuild();
  expect((await getItem(store, actor, "a")).item).toMatchObject({
    visibility: "private",
    latestVersion: 2,
  });
});
