import { expect, it } from "vitest";
import {
  actor,
  content,
  expectCode,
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

/** A store that runs its transactions another way. */
const withBatch = (batch: (statements: D1PreparedStatement[]) => Promise<unknown>): Store => ({
  bucket,
  db: new Proxy(db, {
    get(target, property) {
      if (property === "batch") return batch;
      const value = Reflect.get(target, property);
      return typeof value === "function" ? value.bind(target) : value;
    },
  }),
});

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
  await change(["old"], ["private"]);
  await saveTagged(0, "draft", ["private"], false);
  await change(["private"], ["new"]);
  expect((await itemOf()).draft).toMatchObject({ title: "draft", tags: ["new"] });
  expect(await find("private")).toBe(0);
  await setSharing(store, actor, "a", { visibility: "public", expectedVersion: 1 });

  const draft = { expectedVersion: 1, draftRevision: 1 };
  const published = await publishVersion(store, actor, "a", draft);
  expect(await itemOf()).toMatchObject({ tags: ["new"], hasUnpublishedChanges: false });
  // Nor does the new version give away tags that nobody was to see any more.
  expect((await findSharedManifest(db, { name: "a", key: null }, 2))?.tags).toEqual(["new"]);
  // A retry is one, whatever happened to the tags since.
  await change(["new"], ["newer"]);
  expect(await publishVersion(store, actor, "a", draft)).toEqual(published);
  expect(await tagsOf()).toEqual(["newer"]);
});

it("publishes the tags that were chosen for a draft", async () => {
  await publishTagged(0, "one", ["old"]);
  await change(["old"], ["new"]);
  await saveTagged(0, "one", ["old"], true);
  // Only the tags are others, and that has to show.
  expect(await itemOf()).toMatchObject({ hasUnpublishedChanges: true, draft: { tags: ["old"] } });
  await publishTagged(1, "two", ["two"]);
  await saveTagged(1, "one", ["old"], true);
  await restoreVersion(store, actor, "a", 1, 2);
  expect(await itemOf()).toMatchObject({ hasUnpublishedChanges: true, tags: ["two"] });
  await publishVersion(store, actor, "a", { expectedVersion: 3, draftRevision: 2 });
  expect(await itemOf()).toMatchObject({ hasUnpublishedChanges: false, tags: ["old"] });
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

it("keeps the tags that somebody changes while an old version is restored", async () => {
  await publishTagged(0, "one", ["one"]);
  await publishTagged(1, "two", ["two"]);
  let isChanged = false;
  const racing = withBatch(async (statements) => {
    // The version is about to be written with the tags that were read before.
    if (statements.length > 2 && !isChanged) {
      isChanged = true;
      await change(["two"], ["late"]);
    }
    return db.batch(statements);
  });
  expect(await restoreVersion(racing, actor, "a", 1, 2)).toMatchObject({ version: 3 });
  expect(await itemOf()).toMatchObject({ title: "one", tags: ["late"] });
  expect((await getVersion(store, actor, "a", 3)).tags).toEqual(["late"]);
});

it("does not take a restored version with other tags for something new", async () => {
  await publishTagged(0, "one", ["one"]);
  await publishTagged(1, "two", ["two"]);
  await saveTagged(0, "work", ["two"], false);
  const restore = await takeSnapshot();
  await restoreVersion(store, actor, "a", 1, 2);
  expect(await itemOf()).toMatchObject({ hasUnpublishedChanges: true, tags: ["two"] });
  await restore();
  await rebuild();
  expect(await itemOf()).toMatchObject({ latestVersion: 3, hasUnpublishedChanges: true });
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

it.each(["null", "[1]", "oops"])(
  "publishes nothing that would keep the damaged tags %s",
  async (tags) => {
    await publishTagged(0, "one", ["old"]);
    await change(["old"], ["new"]);
    await db.prepare("UPDATE items SET tags = ?").bind(tags).run();
    const next = { expectedVersion: 1, content: await content("two", { tags: ["old"] }) };
    const kept = publishVersion(store, actor, "a", { ...next, changesTags: false });
    await expect(kept).rejects.toMatchObject({ _tag: "SchemaError" });
    const [latest] = (await db.prepare("SELECT latest_version AS latest FROM items").all()).results;
    expect(latest).toEqual({ latest: 1 });
    // Tags of its own are the way out.
    await publishVersion(store, actor, "a", next);
    expect(await tagsOf()).toEqual(["old"]);
  },
);

it("takes no request for a retry that wants other tags", async () => {
  await publishTagged(0, "one", ["old"]);
  await change(["old"], ["new"]);
  await saveTagged(0, "one", ["old"], false);
  await expectCode(saveTagged(0, "one", ["old"], true), "DRAFT_CONFLICT");
  const first = await saveTagged(1, "one", ["old"], true);
  await expectCode(saveTagged(1, "one", ["old"], false), "DRAFT_CONFLICT");
  expect(await saveTagged(1, "one", ["old"], true)).toEqual(first);

  const next = { expectedVersion: 1, content: await content("two", { tags: ["old"] }) };
  await publishVersion(store, actor, "a", { ...next, changesTags: false });
  await expectCode(publishVersion(store, actor, "a", next), "VERSION_CONFLICT");
});

it("changes no draft whose item is published at the same time", async () => {
  await saveTagged(0, "draft", ["old"]);
  let isPublished = false;
  const racing = withBatch(async (statements) => {
    // The first batch reads the draft.
    const results = await db.batch(statements);
    if (!isPublished) {
      isPublished = true;
      await publishTagged(0, "page", ["page"]);
    }
    return results;
  });
  await expectCode(change(["old"], ["new"], racing), "VERSION_CONFLICT");
  expect(await getDraft(store, actor, "a")).toMatchObject({ revision: 1, tags: ["old"] });
});

it("imports an older backup over a journal with a later change", async () => {
  await publishTagged(0, "one", ["one"]);
  await change(["one"], ["backup"]);
  const { tagsRecord } = await getItem(store, actor, "a");
  const version = await getVersion(store, actor, "a", 1);
  if (!tagsRecord) throw new Error("The tags are missing");
  await change(["backup"], ["later"]);
  await wipeDatabase();
  await content("one");
  await importRecord(store, actor, { schemaVersion: 1, type: "version", ...version });
  await importRecord(store, actor, tagsRecord);
  expect(await tagsOf()).toEqual(["later"]);
  expect(await countPendingJournal(store)).toBe(0);
});

it("goes by the version first, also if two have the same content", async () => {
  await publishTagged(0, "one", ["one"]);
  await change(["one"], ["first"]);
  const { tagsRecord } = await getItem(store, actor, "a");
  if (!tagsRecord) throw new Error("The tags are missing");
  await publishTagged(1, "one", ["one"]);
  const earlier = {
    ...tagsRecord,
    version: 2,
    tags: ["second"],
    changedAt: "2020-01-01T00:00:00.000Z",
  };
  await importRecord(store, actor, earlier);
  expect(await tagsOf()).toEqual(["second"]);
  expect(await (await bucket.get(RECORD))?.json()).toMatchObject({ version: 2 });
});

it("does not count on a version that the journal has lost since", async () => {
  await publishTagged(0, "one", ["one"]);
  await change(["one"], ["mine"]);
  await publishTagged(1, "two", ["two"]);
  await bucket.delete("journal/versions/a/00000002.json");
  expect(await change(["two"], ["other"])).toEqual({ journalPending: true });
  await wipeDatabase();
  await rebuild();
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

it("restores a pending draft from a backup beside an old version that came back", async () => {
  await publishTagged(0, "one", ["one"]);
  await publishTagged(1, "two", ["two"]);
  await saveTagged(0, "work", ["mine"], true);
  await restoreVersion(store, actor, "a", 1, 2);
  const versions = await Promise.all([1, 2, 3].map((one) => getVersion(store, actor, "a", one)));
  expect(versions.map((one) => one.isRestored)).toEqual([false, false, true]);
  const draft = await getDraft(store, actor, "a");
  await wipeDatabase();
  for (const html of ["one", "two"]) await content(html);
  for (const version of versions) {
    await importRecord(store, actor, { schemaVersion: 1, type: "version", ...version });
  }
  await saveDraft(store, actor, "a", {
    ...{ expectedRevision: 0, baseVersion: 2, content: await content("work", { tags: ["mine"] }) },
    ...{ savedAt: draft.updatedAt, changesTags: true },
  });
  expect(await itemOf()).toMatchObject({ hasUnpublishedChanges: true, tags: ["two"] });
});

it("is done with a draft that was published, also if it makes the page what it was before", async () => {
  await publishTagged(0, "one", ["old"]);
  await publishTagged(1, "one", ["new"]);
  await saveTagged(0, "one", ["old"], false);
  await publishVersion(store, actor, "a", { expectedVersion: 2, draftRevision: 1 });
  expect(await itemOf()).toMatchObject({ hasUnpublishedChanges: false, tags: ["new"] });
  // The CLI brings an old version back by publishing it, which says nothing about the draft.
  await saveTagged(1, "work", ["new"], false);
  await publishTagged(3, "one", ["old"]);
  expect((await itemOf()).hasUnpublishedChanges).toBe(true);
  await change(["old"], ["today"]);
  const old = await content("one", { tags: ["today"] });
  const input = { expectedVersion: 4, content: old, changesTags: false };
  await publishVersion(store, actor, "a", input);
  expect(await itemOf()).toMatchObject({ hasUnpublishedChanges: true, tags: ["today"] });
});

it("does not let tags of a version that is lost stand in the way", async () => {
  await publishTagged(0, "one", ["one"]);
  await change(["one"], ["backup"]);
  const { tagsRecord } = await getItem(store, actor, "a");
  if (!tagsRecord) throw new Error("The tags are missing");
  await publishTagged(1, "two", ["two"]);
  await change(["two"], ["lost"]);
  await bucket.delete("journal/versions/a/00000002.json");
  await wipeDatabase();
  await rebuild();
  expect(await tagsOf()).toEqual(["one"]);
  await importRecord(store, actor, tagsRecord);
  expect(await tagsOf()).toEqual(["backup"]);
  expect(await change(["backup"], ["mine"])).toEqual({ journalPending: false });
});

it("passes over a record that is in the place of another item", async () => {
  await publishTagged(0, "one", ["one"]);
  await change(["one"], ["mine"]);
  const { tagsRecord } = await getItem(store, actor, "a");
  if (!tagsRecord) throw new Error("The tags are missing");
  const same = await content("one", { tags: ["one"] });
  await publishVersion(store, actor, "b", { expectedVersion: 0, content: same });
  const misplaced = { ...tagsRecord, itemId: "b", changedAt: "2990-01-01T00:00:00.000Z" };
  await bucket.put(RECORD, JSON.stringify(misplaced));
  await importRecord(store, actor, tagsRecord);
  expect((await getItem(store, actor, "b")).item.tags).toEqual(["one"]);
  // And writes again what D1 thought was there.
  expect(await (await bucket.get(RECORD))?.json()).toMatchObject({ itemId: "a", tags: ["mine"] });
});

it("restores the rest of a backup if the version of the tags has a conflict", async () => {
  await publishTagged(0, "one", ["one"]);
  const restore = await takeSnapshot();
  await publishTagged(1, "two", ["two"]);
  await change(["two"], ["backup"]);
  const { tagsRecord } = await getItem(store, actor, "a");
  if (!tagsRecord) throw new Error("The tags are missing");
  await restore();
  await publishTagged(1, "other", ["other"]);
  await change(["other"], ["mine"]);
  await rebuild();
  await importRecord(store, actor, tagsRecord);
  expect(await tagsOf()).toEqual(["mine"]);
  expect(await countPendingJournal(store)).toBeGreaterThan(0);
});

it("finds no page by tags that only a finished draft still has", async () => {
  await publishTagged(0, "one", ["one"]);
  await saveTagged(0, "two", ["secret"], true);
  expect(await find("secret")).toBe(1);
  await publishVersion(store, actor, "a", { expectedVersion: 1, draftRevision: 1 });
  await change(["secret"], ["new"]);
  expect([await find("secret"), await find("new")]).toEqual([0, 1]);
});

it("keeps the tags of a version that was published after the first look", async () => {
  let isPublished = false;
  const racing: Store = {
    bucket,
    db: new Proxy(db, {
      get(target, property) {
        const value = Reflect.get(target, property);
        if (typeof value !== "function") return value;
        if (property !== "prepare" || isPublished) return value.bind(target);
        return (sql: string) => lateStatement(target.prepare(sql));
      },
    }),
  };
  /** The other publish comes between the answer to the first query and the next one. */
  const lateStatement = (statement: D1PreparedStatement): D1PreparedStatement =>
    new Proxy(statement, {
      get(target, property) {
        const value = Reflect.get(target, property);
        if (typeof value !== "function") return value;
        if (property === "bind") {
          return (...values: unknown[]) => lateStatement(target.bind(...values));
        }
        return async (...rest: unknown[]) => {
          const answer = await value.apply(target, rest);
          if (!isPublished) {
            isPublished = true;
            await publishTagged(0, "one", ["mine"]);
          }
          return answer;
        };
      },
    });
  const input = { expectedVersion: 1, content: await content("two", { tags: ["stale"] }) };
  await publishVersion(racing, actor, "a", { ...input, changesTags: false });
  expect(await itemOf()).toMatchObject({ latestVersion: 2, tags: ["mine"] });
});

it("does not replace tags for a version that a rebuild could not bring back", async () => {
  await publishTagged(0, "one", ["one"]);
  await change(["one"], ["mine"]);
  await publishTagged(1, "two", ["two"]);
  const key = "journal/versions/a/00000002.json";
  const record = await (await bucket.get(key))?.json<object>();
  await bucket.put(key, JSON.stringify({ ...record, title: "damaged" }));
  expect(await change(["two"], ["other"])).toEqual({ journalPending: true });
  await bucket.delete(key);
  await wipeDatabase();
  await rebuild();
  expect(await tagsOf()).toEqual(["mine"]);
});

it("is done with a draft whose page was published directly with other tags", async () => {
  await publishTagged(0, "one", ["one"]);
  await saveTagged(0, "one", ["draft"], true);
  expect((await itemOf()).hasUnpublishedChanges).toBe(true);
  await publishTagged(1, "one", ["mine"]);
  expect(await itemOf()).toMatchObject({ hasUnpublishedChanges: false, tags: ["mine"] });
});

it("judges a record by its content if it is from before old versions were marked", async () => {
  await publishTagged(0, "one", ["one"]);
  await publishTagged(1, "two", ["two"]);
  await saveTagged(0, "work", ["two"], false);
  const restore = await takeSnapshot();
  await publishTagged(2, "one", ["one"]);
  const key = "journal/versions/a/00000003.json";
  const record = await (await bucket.get(key))?.json<object>();
  await bucket.put(key, JSON.stringify({ ...record, isRestored: undefined }));
  await restore();
  await rebuild();
  expect((await getVersion(store, actor, "a", 3)).isRestored).toBe(true);
  expect(await itemOf()).toMatchObject({ latestVersion: 3, hasUnpublishedChanges: true });
});
