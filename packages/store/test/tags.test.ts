import { expect, it } from "vitest";
import {
  actor,
  content,
  expectCode,
  interrupted,
  publish,
  rebuild,
  store,
  storeWithoutJournal,
  takeSnapshot,
  useDatabase,
  wipeDatabase,
} from "./helpers.ts";
import {
  countPendingJournal,
  countUnknownRecords,
  deleteItem,
  findSharedManifest,
  getDraft,
  getItem,
  getVersion,
  importRecord,
  listItems,
  listPublicItems,
  publishVersion,
  purgeDeletedItems,
  RETENTION_DAYS,
  restoreVersion,
  retryPendingJournal,
  runDailyMaintenance,
  runHourlyMaintenance,
  type Store,
  saveDraft,
  setSharing,
  setTags,
} from "./promised.ts";

useDatabase();
const { db, bucket } = store;
const DAY = 24 * 60 * 60 * 1000;
const RECORD = "journal/tags/a.json";

const publishTagged = async (expectedVersion: number, html: string, tags: string[]) =>
  publishVersion(store, actor, "a", { expectedVersion, content: await content(html, { tags }) });
const change = (expectedTags: string[], tags: string[], to = store) =>
  setTags(to, actor, "a", { tags, expectedTags });
const saveTagged = async (
  expectedRevision: number,
  html: string,
  tags: string[],
  changesTags?: boolean,
) =>
  saveDraft(store, actor, "a", {
    ...{ expectedRevision, baseVersion: 1, content: await content(html, { tags }) },
    ...(changesTags !== undefined && { changesTags }),
  });
const itemOf = async () => (await getItem(store, actor, "a")).item;
const tagsOf = async () => (await itemOf()).tags;
const find = async (query: string) =>
  (await listItems(store, actor, { query, sort: "updated", limit: 50 })).items.length;

it("changes the tags without a new version or a new place in the lists", async () => {
  await publishTagged(0, "one", ["old"]);
  await setSharing(store, actor, "a", { visibility: "public", expectedVersion: 1 });
  const before = await itemOf();
  expect(await change(["old"], ["new"])).toEqual({ journalPending: false });

  expect(await itemOf()).toEqual({ ...before, tags: ["new"] });
  expect(await listPublicItems(db)).toMatchObject([{ id: "a", version: 1, tags: ["new"] }]);
  expect([await find("new"), await find("old")]).toEqual([1, 0]);
  // What was published stays as it was.
  expect((await getVersion(store, actor, "a", 1)).tags).toEqual(["old"]);
  expect((await findSharedManifest(db, { name: "a", key: null }, 1))?.tags).toEqual(["old"]);
});

it("does not undo what somebody else changed in the meantime", async () => {
  await publishTagged(0, "one", ["one"]);
  await change(["one"], ["two"]);
  await expectCode(change(["one"], ["three"]), "VERSION_CONFLICT");
  expect(await tagsOf()).toEqual(["two"]);
  // Sent twice, because the first answer got lost.
  expect(await change(["one"], ["two"])).toEqual({ journalPending: false });
  await change(["two"], []);
  expect(await tagsOf()).toEqual([]);

  await deleteItem(store, actor, "a", { expectedVersion: 1, expectedDraftRevision: 0 });
  await expectCode(change([], ["four"]), "ITEM_DELETED");
});

it("takes the tags of a new version, and keeps them when an old one comes back", async () => {
  await publishTagged(0, "one", ["one"]);
  await change(["one"], ["changed"]);
  await publishTagged(1, "two", ["two"]);
  expect(await tagsOf()).toEqual(["two"]);

  await change(["two"], ["mine"]);
  expect(await restoreVersion(store, actor, "a", 1, 2)).toMatchObject({ journalPending: false });
  expect(await tagsOf()).toEqual(["mine"]);
  // Published again on purpose.
  await publishTagged(3, "three", ["one"]);
  expect(await tagsOf()).toEqual(["one"]);
});

it("publishes a draft without bringing back the tags of its time", async () => {
  await publishTagged(0, "one", ["old"]);
  await saveTagged(0, "draft", ["old"]);
  await change(["old"], ["new"]);
  expect((await itemOf()).draft).toMatchObject({ title: "draft", tags: ["new"] });
  // The CLI repeats the tags of the draft.
  await saveTagged(1, "draft 2", ["old"], false);
  expect((await itemOf()).draft).toMatchObject({ title: "draft 2", tags: ["new"] });
  expect(await find("old")).toBe(0);

  const { fingerprint } = await getDraft(store, actor, "a");
  await publishVersion(store, actor, "a", { expectedVersion: 1, draftRevision: 2 });
  expect(await itemOf()).toMatchObject({ tags: ["new"], hasUnpublishedChanges: false });
  expect((await getVersion(store, actor, "a", 2)).fingerprint).toBe(fingerprint);

  // The same goes for a draft that begins with one that was published.
  await change(["new"], ["newer"]);
  await saveTagged(2, "draft 3", ["old"], false);
  await publishVersion(store, actor, "a", { expectedVersion: 2, draftRevision: 3 });
  expect(await tagsOf()).toEqual(["newer"]);
});

it("publishes the tags that were chosen for a draft", async () => {
  await publishTagged(0, "one", ["old"]);
  await saveTagged(0, "draft", ["old"]);
  await change(["old"], ["new"]);
  await saveTagged(1, "draft", ["old"], true);
  expect((await itemOf()).draft).toMatchObject({ tags: ["old"] });
  // Saved once more, without choosing any.
  await saveTagged(2, "draft 2", ["old"], false);
  await publishVersion(store, actor, "a", { expectedVersion: 1, draftRevision: 3 });
  expect(await tagsOf()).toEqual(["old"]);
});

it("changes the tags of the draft while nothing is published", async () => {
  const { updatedAt } = await saveTagged(0, "draft", ["old"]);
  await expectCode(change(["other"], ["new"]), "VERSION_CONFLICT");
  await change(["old"], ["new"]);
  expect(await itemOf()).toMatchObject({ tags: ["new"], draftRevision: 2, updatedAt });
  expect(await countPendingJournal(store)).toBe(0);
  await publishVersion(store, actor, "a", { expectedVersion: 0, draftRevision: 2 });
  expect(await tagsOf()).toEqual(["new"]);
});

it("brings the tags back from the journal", async () => {
  await publishTagged(0, "one", ["one"]);
  await publishTagged(1, "two", ["two"]);
  await change(["two"], ["first"]);
  const restore = await takeSnapshot();
  await change(["first"], ["second"]);
  for (const lose of [wipeDatabase, restore]) {
    await lose();
    expect(await countUnknownRecords(store)).toBeGreaterThan(0);
    expect((await runDailyMaintenance(store)).problem).toBe("DATABASE_BEHIND");
    expect(await rebuild()).toEqual({ missing: [], conflicts: [] });
    expect(await tagsOf()).toEqual(["second"]);
    expect(await countUnknownRecords(store)).toBe(0);
    expect(await countPendingJournal(store)).toBe(0);
  }
  // Those of an earlier version are over.
  await publishTagged(2, "three", ["three"]);
  await wipeDatabase();
  await rebuild();
  expect(await tagsOf()).toEqual(["three"]);
});

it("keeps the tags of a restored version through a rebuild", async () => {
  await publishTagged(0, "one", ["one"]);
  await publishTagged(1, "two", ["two"]);
  await restoreVersion(store, actor, "a", 1, 2);
  await wipeDatabase();
  await rebuild();
  expect(await itemOf()).toMatchObject({ title: "one", tags: ["two"], latestVersion: 3 });
});

it("writes the tags later if the journal cannot take them", async () => {
  await publishTagged(0, "one", ["one"]);
  expect(await change(["one"], ["two"], storeWithoutJournal)).toEqual({ journalPending: true });
  expect(await countPendingJournal(store)).toBe(1);
  // A rebuild does not take the older record for the later one.
  await rebuild();
  expect(await tagsOf()).toEqual(["two"]);
  expect(await retryPendingJournal(store)).toEqual({ failed: 0 });
  expect(await countPendingJournal(store)).toBe(0);

  await bucket.delete(RECORD);
  await runDailyMaintenance(store);
  expect(await countPendingJournal(store)).toBe(1);
  await runHourlyMaintenance(store);
  expect(await (await bucket.get(RECORD))?.json()).toMatchObject({ version: 1, tags: ["two"] });
});

it("orders two changes that the clock cannot tell apart", async () => {
  await publishTagged(0, "one", ["one"]);
  await change(["one"], ["two"]);
  const ahead = "2999-12-31T23:59:59.999Z";
  await db.prepare("UPDATE items SET tags_changed_at = ?1").bind(ahead).run();
  await change(["two"], ["three"]);
  expect(await (await bucket.get(RECORD))?.json()).toMatchObject({
    changedAt: "3000-01-01T00:00:00.000Z",
    tags: ["three"],
  });
});

it("does not give the tags to other content that took the number of the version", async () => {
  await publishTagged(0, "one", ["one"]);
  const restore = await takeSnapshot();
  await publishTagged(1, "two", ["two"]);
  await change(["two"], ["changed"]);
  await restore();
  await publishTagged(1, "other", ["other"]);
  expect((await rebuild()).conflicts).toEqual(["a v2"]);
  expect(await tagsOf()).toEqual(["other"]);

  // The owner decides for what is there, as the guide says. Nothing is in the way any more.
  await bucket.delete("journal/versions/a/00000002.json");
  expect(await runHourlyMaintenance(store)).toMatchObject({ state: "current" });
});

it("recognizes a record without a mark, and one that is damaged", async () => {
  await publishTagged(0, "one", ["one"]);
  await change(["one"], ["two"]);
  const text = (await (await bucket.get(RECORD))?.text()) ?? "";
  await bucket.put(RECORD, text);
  expect(await countUnknownRecords(store)).toBe(0);
  await db
    .prepare("UPDATE items SET tags = NULL, tags_version = NULL, tags_changed_at = NULL")
    .run();
  expect(await countUnknownRecords(store)).toBe(1);

  for (const damaged of ["{", text.replace('"two"', '""'), text.replace(/\.\d{3}Z/, "Z")]) {
    await bucket.put(RECORD, damaged);
    expect(await countUnknownRecords(store)).toBe(1);
    await expect(rebuild()).rejects.toThrow(`${RECORD} is not readable`);
  }
});

it("restores the tags from a backup, unless there are later ones", async () => {
  await publishTagged(0, "one", ["one"]);
  await change(["one"], ["two"]);
  const { tagsRecord } = await getItem(store, actor, "a");
  const version = await getVersion(store, actor, "a", 1);
  if (!tagsRecord) throw new Error("The tags are missing");
  await change(["two"], ["three"]);
  await importRecord(store, actor, tagsRecord);
  expect(await tagsOf()).toEqual(["three"]);

  await wipeDatabase();
  await bucket.delete(["journal/versions/a/00000001.json", RECORD]);
  await content("one");
  // Nothing to say about a version that is not there.
  await importRecord(store, actor, tagsRecord);
  await importRecord(store, actor, { schemaVersion: 1, type: "version", ...version });
  expect(await tagsOf()).toEqual(["one"]);
  await importRecord(store, actor, tagsRecord);
  expect(await tagsOf()).toEqual(["two"]);
  expect(await countPendingJournal(store)).toBe(0);
  expect((await getItem(store, actor, "a")).tagsRecord).toEqual(tagsRecord);
});

it("does not replace the tags in the journal before their version is there", async () => {
  await publishTagged(0, "one", ["one"]);
  await publishTagged(1, "two", ["two"]);
  await change(["two"], ["mine"]);
  // The journal takes everything but this version.
  const partly: Store = {
    db,
    bucket: new Proxy(bucket, {
      get(target, property) {
        if (property === "put") {
          return (key: string, ...rest: [string]) =>
            key.startsWith("journal/versions/")
              ? Promise.reject(new Error("R2 is unavailable"))
              : target.put(key, ...rest);
        }
        const value = Reflect.get(target, property);
        return typeof value === "function" ? value.bind(target) : value;
      },
    }),
  };
  expect(await restoreVersion(partly, actor, "a", 1, 2)).toMatchObject({ journalPending: true });
  expect(await change(["mine"], ["other"], partly)).toEqual({ journalPending: true });
  const restore = await takeSnapshot();
  await wipeDatabase();
  await rebuild();
  expect(await itemOf()).toMatchObject({ latestVersion: 2, tags: ["mine"] });

  await restore();
  expect(await retryPendingJournal(store)).toEqual({ failed: 0 });
  await wipeDatabase();
  await rebuild();
  expect(await itemOf()).toMatchObject({ latestVersion: 3, tags: ["other"] });
});

it("says that the tags are pending when a restore is repeated", async () => {
  await publishTagged(0, "one", ["one"]);
  await publishTagged(1, "two", ["two"]);
  const withoutTags = interrupted(
    "put",
    "before",
    (key) => key === RECORD,
    () => Promise.reject(new Error("R2 is unavailable")),
  );
  const pending = { version: 3, journalPending: true };
  expect(await restoreVersion(withoutTags, actor, "a", 1, 2)).toMatchObject(pending);
  expect(await restoreVersion(store, actor, "a", 1, 2)).toMatchObject(pending);
  await retryPendingJournal(store);
  expect(await restoreVersion(store, actor, "a", 1, 2)).toMatchObject({ journalPending: false });
});

it("lets no change on a version of the past replace that of a later one", async () => {
  await publishTagged(0, "one", ["one"]);
  const restore = await takeSnapshot();
  await publishTagged(1, "two", ["two"]);
  await change(["two"], ["precious"]);
  await restore();
  expect(await change(["one"], ["late"])).toEqual({ journalPending: true });
  await rebuild();
  expect(await tagsOf()).toEqual(["precious"]);
  expect(await countPendingJournal(store)).toBe(0);

  // Nor does an import of what was changed on the first version, however late.
  const { tagsRecord } = await getItem(store, actor, "a");
  const { fingerprint } = await getVersion(store, actor, "a", 1);
  const changedAt = "2999-01-01T00:00:00.000Z";
  if (!tagsRecord) throw new Error("The tags are missing");
  await importRecord(store, actor, { ...tagsRecord, version: 1, fingerprint, changedAt });
  expect(await tagsOf()).toEqual(["precious"]);
});

it("keeps a change that was made while the CLI uploaded the next version", async () => {
  await publishTagged(0, "one", ["old"]);
  await change(["old"], ["new"]);
  const next = { expectedVersion: 1, content: await content("two", { tags: ["old"] }) };
  await publishVersion(store, actor, "a", { ...next, changesTags: false });
  expect(await itemOf()).toMatchObject({ title: "two", tags: ["new"] });
  // The same goes for the first draft.
  await change(["new"], ["newer"]);
  await saveTagged(0, "draft", ["new"], false);
  await publishVersion(store, actor, "a", { expectedVersion: 2, draftRevision: 1 });
  expect(await tagsOf()).toEqual(["newer"]);
});

it("shows a draft that only brings back old tags, and takes it for no retry", async () => {
  await publishTagged(0, "one", ["old"]);
  await change(["old"], ["new"]);
  await saveTagged(0, "one", ["old"], false);
  expect(await itemOf()).toMatchObject({ hasUnpublishedChanges: false });
  await expectCode(saveTagged(0, "one", ["old"], true), "DRAFT_CONFLICT");
  await saveTagged(1, "one", ["old"], true);
  expect(await saveTagged(1, "one", ["old"], true)).toMatchObject({ revision: 2 });
  expect(await itemOf()).toMatchObject({ hasUnpublishedChanges: true, draft: { tags: ["old"] } });
  await publishVersion(store, actor, "a", { expectedVersion: 1, draftRevision: 2 });
  expect(await itemOf()).toMatchObject({ hasUnpublishedChanges: false, tags: ["old"] });
});

it("changes no draft whose item is published at the same time", async () => {
  await saveTagged(0, "draft", ["old"]);
  let isPublished = false;
  const racing: Store = {
    bucket,
    db: new Proxy(db, {
      get(target, property) {
        if (property === "batch") {
          // The first batch reads the draft.
          return async (statements: D1PreparedStatement[]) => {
            const results = await target.batch(statements);
            if (!isPublished) {
              isPublished = true;
              await publishTagged(0, "page", ["page"]);
            }
            return results;
          };
        }
        const value = Reflect.get(target, property);
        return typeof value === "function" ? value.bind(target) : value;
      },
    }),
  };
  await expectCode(change(["old"], ["new"], racing), "VERSION_CONFLICT");
  expect(await getDraft(store, actor, "a")).toMatchObject({ revision: 1, tags: ["old"] });
});

it("knows after a rebuild that the tags of a draft were published", async () => {
  await publishTagged(0, "one", ["one"]);
  await saveTagged(0, "draft", ["chosen"], true);
  const restore = await takeSnapshot();
  await publishVersion(store, actor, "a", { expectedVersion: 1, draftRevision: 1 });
  await restore();
  await rebuild();
  await change(["chosen"], ["mine"]);
  await saveTagged(1, "draft 2", ["chosen"], false);
  await publishVersion(store, actor, "a", { expectedVersion: 2, draftRevision: 2 });
  expect(await tagsOf()).toEqual(["mine"]);
});

it("leaves nothing of the tags once a deleted item is purged", async () => {
  await publishTagged(0, "one", ["one"]);
  await change(["one"], ["secret"]);
  await deleteItem(store, actor, "a", { expectedVersion: 1, expectedDraftRevision: 0 });
  expect(await purgeDeletedItems(store, Date.now() + (RETENTION_DAYS + 1) * DAY)).toEqual({
    purged: 1,
    failed: 0,
  });
  expect(await bucket.head(RECORD)).toBeNull();
  expect(await db.prepare("SELECT tags FROM items").first()).toEqual({ tags: null });
  await publish("b", 0, "other");
  expect(await runDailyMaintenance(store)).toMatchObject({ problem: null });
});
