import type { DurableRecord } from "@keepstuff/core";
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
  importRecord,
  runHourlyMaintenance,
  saveDraft,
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

it("records a withdrawal again that R2 has lost, when a backup brings the same one", async () => {
  await share("public");
  await withdraw();
  const record = await savedDecision();
  await bucket.delete(recordKey(2));
  await importRecord(store, actor, record);
  await wipeDatabase();
  await rebuild();
  expect(await visibilityOf("a")).toBe("private");
});

it("records a withdrawal again that R2 has lost, when a backup brings an older decision", async () => {
  await share("public");
  const older = await savedDecision();
  await withdraw();
  await bucket.delete(recordKey(2));
  await importRecord(store, actor, older);
  await wipeDatabase();
  await rebuild();
  expect(await visibilityOf("a")).toBe("private");
});

/** The second decision of two installations that have the first one in common. */
const decisions = {
  public: () => share("public"),
  private: () => withdraw(),
};
it.each([
  ["both have", "private", "public"],
  ["D1 waits to write", "private", "public"],
  ["only R2 has", "private", "public"],
  ["both have", "public", "private"],
  ["only R2 has", "public", "private"],
] as const)(
  "shows an item to nobody when %s another decision than the backup's with its number (%s, %s)",
  async (where, imported, own) => {
    await share("link");
    const first = await takeSnapshot();
    await decisions[imported]();
    const record = await savedDecision();
    await bucket.delete(recordKey(2));
    await first();
    if (where === "D1 waits to write") await share("public", 1, offline);
    else await decisions[own]();
    if (where === "only R2 has") await first();
    await importRecord(store, actor, record);
    await importRecord(store, actor, record); // Again, as after an interruption.
    await wipeDatabase();
    await rebuild();
    expect(await visibilityOf("a")).toBe("private");
  },
);

it("goes by the narrower of two decisions with the same number and link", async () => {
  await share("link");
  const narrow = await savedDecision();
  await share("public");
  await share("link");
  await share("public"); // The fourth one.
  await importRecord(store, actor, { ...narrow, revision: 4 });
  await rebuild();
  expect(await savedDecision()).toEqual({ ...narrow, revision: 5 });
  // What was decided since is later than both.
  await share("public");
  await importRecord(store, actor, { ...narrow, revision: 5 });
  expect(await visibilityOf("a")).toBe("public");
});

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

it("imports no number that leaves no room for the next one", async () => {
  await share("public");
  const revision = Number.MAX_SAFE_INTEGER;
  const huge = importRecord(store, actor, { ...(await savedDecision()), revision });
  await expect(huge).rejects.toMatchObject({ _tag: "INVALID_INPUT" });
});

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

it("records a withdrawal from a backup before D1 knows the item", async () => {
  await share("public");
  await withdraw();
  const record = await savedDecision();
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

it.each(["lost", "there"])(
  "shares no version of an import that is withdrawn, although the journal does, with D1 %s",
  async (d1) => {
    await share("public");
    const onlyFirst = await takeSnapshot();
    await publish("a", 1, "second");
    // The version records are gone, and only a backup has them. The one about sharing survived.
    const records: DurableRecord[] = [];
    for (const { key } of (await bucket.list({ prefix: "journal/versions/a/" })).objects) {
      records.push((await (await bucket.get(key))?.json<DurableRecord>()) as DurableRecord);
      await bucket.delete(key);
    }
    await (d1 === "lost" ? wipeDatabase() : onlyFirst());
    for (const text of ["one", "second"]) await upload(text);
    await withdrawForImport(store, actor, "a");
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
  await importRecord(store, actor, { ...shared, visibility: "link" });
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

it("records what R2 has lost when an import is repeated after it could not", async () => {
  await share("link");
  const older = await savedDecision();
  await share("public");
  await bucket.delete(recordKey(2));
  const readOnly = failingStore("put", (key) => key.startsWith("journal/sharing/"));
  await expect(importRecord(readOnly, actor, older)).rejects.toThrow();
  await importRecord(store, actor, older);
  expect(await countPendingJournal(store)).toBe(0);
  await wipeDatabase();
  await rebuild();
  expect(await visibilityOf("a")).toBe("public");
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

it("keeps the link when a backup has a narrower decision with the number of D1", async () => {
  await share("link");
  const first = await savedDecision();
  await share("public");
  await bucket.delete(recordKey(2));
  await importRecord(store, actor, { ...first, revision: 2 });
  const { publicId, visibility } = await savedDecision();
  expect({ publicId, visibility }).toEqual({ publicId: first.publicId, visibility: "link" });
  expect(await visibilityOf("a")).toBe("link");
});

it("imports no share next to versions that only the journal has", async () => {
  await share("public");
  const shared = await savedDecision();
  await publish("a", 1, "nobody may see this");
  const first = await (await bucket.get("journal/versions/a/00000001.json"))?.json<DurableRecord>();
  await bucket.delete(recordKey(1));
  await wipeDatabase();
  await upload("one");
  await importRecord(store, actor, first as DurableRecord);
  await expect(importRecord(store, actor, shared)).rejects.toMatchObject({
    _tag: "INVALID_INPUT",
    message: expect.stringContaining("Rebuild first"),
  });
  await rebuild();
  expect((await getItem(store, actor, "a")).item).toMatchObject({
    visibility: "private",
    latestVersion: 2,
  });
});

it("applies a withdrawal of a backup to D1 also when the journal has it already", async () => {
  await share("public");
  const shared = await takeSnapshot();
  await withdraw();
  const record = await savedDecision();
  await shared();
  await importRecord(store, actor, record);
  expect(await visibilityOf("a")).toBe("private");
  expect(await countPendingJournal(store)).toBe(0);
  expect(await countUnknownRecords(store)).toBe(0);
});

it("imports no share next to an earlier version that only the journal has", async () => {
  await publish("a", 1, "second");
  await share("public", 2);
  const shared = await savedDecision();
  await bucket.delete(recordKey(1));
  // Of the two versions, the backup only has the second one.
  const second = await (
    await bucket.get("journal/versions/a/00000002.json")
  )?.json<DurableRecord>();
  await wipeDatabase();
  await upload("second");
  await importRecord(store, actor, second as DurableRecord);
  await expect(importRecord(store, actor, shared)).rejects.toThrow("Rebuild first");
});

it("imports no share of what D1 shows already if the journal withdrew it for a later version", async () => {
  await share("public");
  const shared = await savedDecision();
  const goBack = await takeSnapshot();
  await withdraw();
  await publish("a", 1, "nobody may see this");
  await goBack();
  const other = importRecord(store, actor, { ...shared, revision: 3 });
  await expect(other).rejects.toThrow("Rebuild first");
  await rebuild();
  expect(await visibilityOf("a")).toBe("private");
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

it("writes no share that R2 has lost next to versions that only the journal has", async () => {
  await share("public");
  const shared = await savedDecision();
  await withdraw();
  await share("public");
  const goBack = await takeSnapshot();
  await bucket.delete(recordKey(3));
  await publish("a", 1, "nobody may see this");
  await goBack();
  await expect(importRecord(store, actor, shared)).rejects.toThrow("Rebuild first");
  await wipeDatabase();
  await rebuild();
  expect(await visibilityOf("a")).toBe("private");
});

it("writes no share that R2 has lost because of a withdrawal that came before it", async () => {
  await share("public");
  await withdraw();
  const withdrawn = await savedDecision();
  await share("public");
  const goBack = await takeSnapshot();
  await bucket.delete([recordKey(2), recordKey(3)]);
  await bucket.put(recordKey(1), JSON.stringify({ ...withdrawn, revision: 1 }));
  await publish("a", 1, "nobody may see this");
  await goBack();
  await expect(importRecord(store, actor, withdrawn)).rejects.toThrow("Rebuild first");
  await wipeDatabase();
  await rebuild();
  expect(await visibilityOf("a")).toBe("private");
});

it("writes no share that R2 has lost for an item with a conflict either", async () => {
  await share("public");
  const shared = await savedDecision();
  const goBack = await takeSnapshot();
  await publish("a", 1, "nobody may see this");
  await goBack();
  await bucket.delete(recordKey(1));
  await db.exec("UPDATE items SET has_conflict = 1");
  const later = importRecord(store, actor, { ...shared, revision: 5 });
  await expect(later).rejects.toThrow("Rebuild first");
});

it("shares no item with a conflict next to a version that the journal withdrew", async () => {
  await share("public");
  const shared = await savedDecision();
  const goBack = await takeSnapshot();
  await withdraw();
  await publish("a", 1, "nobody may see this");
  await goBack();
  // As after an import whose version 2 was another one.
  await db.exec("UPDATE items SET has_conflict = 1");
  const later = importRecord(store, actor, { ...shared, revision: 3 });
  await expect(later).rejects.toThrow("Rebuild first");
  await rebuild();
  expect(await visibilityOf("a")).toBe("private");
});

it.each(["with", "without"])(
  "imports no share if the journal has another version with that number, %s a mark",
  async (mark) => {
    await share("public");
    const shared = await savedDecision();
    const old = await takeSnapshot();
    const key = "journal/versions/a/00000001.json";
    await wipeDatabase();
    await bucket.delete([key, recordKey(1)]);
    await publish("a", 0, "nobody may see this");
    await old();
    const other = (await (await bucket.get(key))?.text()) ?? "";
    if (mark === "without") await bucket.put(key, other);
    const later = importRecord(store, actor, { ...shared, revision: 2 });
    await expect(later).rejects.toThrow("Rebuild first");
    await importRecord(store, actor, { ...shared, ...{ visibility: "private", publicId: null } });
  },
);

it("tells a version that could not be compared from one that is unknown", async () => {
  await share("public");
  const shared = { ...(await savedDecision()), revision: 2 };
  const key = "journal/versions/a/00000001.json";
  const text = (await (await bucket.get(key))?.text()) ?? "";
  await bucket.put(key, text); // From before there were marks.
  const unwritten = failingStore("put", (name) => name === key);
  await expect(importRecord(unwritten, actor, shared)).rejects.toMatchObject({
    _tag: "UNAVAILABLE",
  });
  await importRecord(store, actor, shared);

  await bucket.put(`${key}.bak`, "{}");
  const later = importRecord(store, actor, { ...shared, revision: 3 });
  await expect(later).rejects.toThrow("is not readable"); // A rebuild stops there as well.
});
