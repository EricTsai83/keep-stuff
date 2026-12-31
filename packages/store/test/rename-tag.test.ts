import type { RenamedPage } from "@keepstuff/core";
import { expect, it } from "vitest";
import {
  actor,
  content,
  count,
  expectCode,
  publish,
  rebuild,
  store,
  storeWithoutJournal,
  useDatabase,
  wipeDatabase,
} from "./helpers.ts";
import {
  countPendingJournal,
  deleteItem,
  findSharedManifest,
  getDraft,
  getItem,
  getVersion,
  listItems,
  listPublicItems,
  publishVersion,
  renameTag,
  restoreVersion,
  retryPendingJournal,
  type Store,
  saveDraft,
  setSharing,
  setTags,
  undoRename,
} from "./promised.ts";

useDatabase();
const { db, bucket } = store;

const publishTagged = async (id: string, expectedVersion: number, tags: string[], html = id) =>
  publishVersion(store, actor, id, { expectedVersion, content: await content(html, { tags }) });
const saveTagged = async (
  id: string,
  expectedRevision: number,
  tags: string[],
  { html = "draft", changesTags = true } = {},
) =>
  saveDraft(store, actor, id, {
    ...{ expectedRevision, baseVersion: 0, changesTags },
    content: await content(html, { tags }),
  });
const rename = (
  [from, to]: [string, string],
  pages: string[],
  { merges = false, target = store, publicPages = [] as string[] } = {},
) => renameTag(target, actor, { from, to, pages, publicPages, merges });
const idsOf = ({ pages }: Pick<Receipt, "pages">) => pages.map(({ id }) => id);
type Receipt = { renamedAt: string; pages: readonly RenamedPage[] };
const undo = (
  [from, to]: [string, string],
  { renamedAt, pages }: Receipt,
  { target = store } = {},
) => undoRename(target, actor, { from, to, renamedAt, pages });
const itemOf = async (id: string) => (await getItem(store, actor, id)).item;
const tagsOf = async (id: string) => (await itemOf(id)).tags;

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

it("renames a tag on every page at once, without new versions or places in the lists", async () => {
  await publishTagged("a", 0, ["CSS", "ai"]);
  await publishTagged("b", 0, ["CSS"]);
  await publishTagged("c", 0, ["css3"]);
  await setSharing(store, actor, "a", { visibility: "public", expectedVersion: 1 });
  const before = await itemOf("a");

  const publicPages = ["a"];
  expect(await rename(["CSS", "style"], ["a", "b"], { publicPages })).toEqual({
    renamedAt: expect.any(String),
    pages: [
      { id: "a", version: 1, draftRevision: 0, isPublic: true, tags: "renamed" },
      { id: "b", version: 1, draftRevision: 0, isPublic: false, tags: "renamed" },
    ],
    journalPending: false,
  });
  expect(await itemOf("a")).toEqual({ ...before, tags: ["ai", "style"] });
  expect([await tagsOf("b"), await tagsOf("c")]).toEqual([["style"], ["css3"]]);
  expect(await listPublicItems(db)).toMatchObject([{ id: "a", tags: ["ai", "style"] }]);
  // What was published stays as it was.
  expect((await getVersion(store, actor, "a", 1)).tags).toEqual(["CSS", "ai"]);
  expect((await findSharedManifest(db, { name: "a", key: null }, 1))?.tags).toEqual(["CSS", "ai"]);

  await wipeDatabase();
  await rebuild();
  expect([await tagsOf("a"), await tagsOf("b")]).toEqual([["ai", "style"], ["style"]]);
});

it("makes one of two tags, and can tell them apart again", async () => {
  await publishTagged("both", 0, ["CSS", "css", "x"]);
  await publishTagged("new", 0, ["css"]);
  await publishTagged("old", 0, ["CSS"]);
  const renamed = await rename(["CSS", "css"], ["both", "old"], { merges: true });
  expect(renamed.pages).toMatchObject([
    { id: "both", tags: "merged" },
    { id: "old", tags: "renamed" },
  ]);
  expect(await tagsOf("both")).toEqual(["css", "x"]);
  for (const id of ["new", "old"]) expect(await tagsOf(id)).toEqual(["css"]);

  const undone = { pages: idsOf(renamed), journalPending: false };
  expect(await undo(["CSS", "css"], renamed)).toEqual(undone);
  // Sent twice, because the first answer got lost.
  expect(await undo(["CSS", "css"], renamed)).toEqual(undone);
  expect(await tagsOf("both")).toEqual(["CSS", "css", "x"]);
  expect(await tagsOf("new")).toEqual(["css"]);
  expect(await tagsOf("old")).toEqual(["CSS"]);

  await wipeDatabase();
  await rebuild();
  expect([await tagsOf("both"), await tagsOf("old")]).toEqual([["CSS", "css", "x"], ["CSS"]]);
});

it("leaves a page as it is if anything was decided about its tags since", async () => {
  const ids = ["again", "deleted", "gone", "more", "same", "version"];
  for (const id of ids) await publishTagged(id, 0, ["CSS"]);
  const renamed = await rename(["CSS", "css"], ids);
  const change = (id: string, tags: string[]) =>
    setTags(store, actor, id, { tags, expectedTags: ["css"] });
  // Who wants both now would lose the new one.
  await change("again", ["CSS", "css"]);
  await change("gone", ["other"]);
  await change("more", ["css", "more"]);
  // Taken away and given back is a decision too.
  await change("same", ["other"]);
  await setTags(store, actor, "same", { tags: ["css"], expectedTags: ["other"] });
  await publishTagged("version", 1, ["css"], "other");
  await deleteItem(store, actor, "deleted", { expectedVersion: 1, expectedDraftRevision: 0 });
  await publishTagged("b", 0, ["CSS"]);
  expect(await undo(["CSS", "css"], renamed)).toMatchObject({ pages: [] });
  expect(await tagsOf("again")).toEqual(["CSS", "css"]);
  expect(await tagsOf("gone")).toEqual(["other"]);
  expect(await tagsOf("more")).toEqual(["css", "more"]);
  expect([await tagsOf("same"), await tagsOf("version")]).toEqual([["css"], ["css"]]);
});

it("changes nothing if the owner has not seen all of it", async () => {
  await publishTagged("a", 0, ["CSS"]);
  await publishTagged("b", 0, ["CSS"]);
  await expectCode(rename(["CSS", "css"], ["a"]), "VERSION_CONFLICT");
  await expectCode(rename(["CSS", "css"], ["a", "b", "c"]), "VERSION_CONFLICT");
  await expectCode(rename(["unknown", "css"], []), "VERSION_CONFLICT");
  await publishTagged("c", 0, ["css"]);
  await expectCode(rename(["CSS", "css"], ["a", "b"]), "VERSION_CONFLICT");
  // There is nothing to merge with any more.
  await expectCode(rename(["CSS", "style"], ["a", "b"], { merges: true }), "VERSION_CONFLICT");
  // A deleted page is no reason to think that it was done before.
  await deleteItem(store, actor, "b", { expectedVersion: 1, expectedDraftRevision: 0 });
  await expectCode(rename(["gone", "css"], ["b"]), "VERSION_CONFLICT");
  expect(await tagsOf("a")).toEqual(["CSS"]);

  // Sent twice, because the first answer got lost.
  const merging = { merges: true };
  expect((await rename(["CSS", "css"], ["a"], merging)).pages).toHaveLength(1);
  expect((await rename(["CSS", "css"], ["a"], merging)).pages).toEqual([]);
});

it("does not change what everyone sees if the owner has not seen that", async () => {
  await publishTagged("a", 0, ["ai"]);
  await setSharing(store, actor, "a", { visibility: "public", expectedVersion: 1 });
  await saveTagged("a", 0, ["CSS"]);
  const old = { publicPages: [] };
  // It was only in the draft, which was published meanwhile.
  await publishVersion(store, actor, "a", { expectedVersion: 1, draftRevision: 1 });
  await expectCode(rename(["CSS", "css"], ["a"], old), "VERSION_CONFLICT");
  expect(await listPublicItems(db)).toMatchObject([{ id: "a", tags: ["CSS"] }]);
  await rename(["CSS", "css"], ["a"], { publicPages: ["a"] });
  expect(await listPublicItems(db)).toMatchObject([{ id: "a", tags: ["css"] }]);
});

it("renames the tags of drafts, whether anything is published or not", async () => {
  await saveTagged("only", 0, ["CSS"]);
  await publishTagged("chosen", 0, ["ai"]);
  await saveTagged("chosen", 0, ["CSS", "css"]);
  await publishTagged("follows", 0, ["CSS"]);
  await saveTagged("follows", 0, ["CSS"], { changesTags: false });
  const before = [await itemOf("only"), await itemOf("chosen")] as const;

  const ids = ["only", "chosen", "follows"];
  const renamed = await rename(["CSS", "css"], ids, { merges: true });
  expect(renamed.pages).toEqual([
    { id: "chosen", version: 1, draftRevision: 2, isPublic: false, draft: "merged" },
    { id: "follows", version: 1, draftRevision: 1, isPublic: false, tags: "renamed" },
    { id: "only", version: 0, draftRevision: 2, isPublic: false, draft: "renamed" },
  ]);
  const { draftFingerprint: _, ...only } = before[0];
  expect(await itemOf("only")).toMatchObject({ ...only, tags: ["css"], draftRevision: 2 });
  expect(await itemOf("chosen")).toMatchObject({ tags: ["ai"], draft: { tags: ["css"] } });
  expect(await itemOf("follows")).toMatchObject({ tags: ["css"], draft: { tags: ["css"] } });
  // As if it had been saved like this, only not at another time.
  const saved = await getDraft(store, actor, "chosen");
  expect(saved).toMatchObject({ revision: 2, updatedAt: before[1].draftUpdatedAt });
  await saveTagged("same", 0, ["css"]);
  expect(saved.fingerprint).toBe((await getDraft(store, actor, "same")).fingerprint);

  expect(await undo(["CSS", "css"], renamed)).toMatchObject({ pages: idsOf(renamed) });
  expect(await itemOf("only")).toMatchObject({ ...before[0], draftRevision: 3 });
  expect(await itemOf("chosen")).toMatchObject({ draft: { tags: ["CSS", "css"] } });
  expect(await itemOf("follows")).toMatchObject({ tags: ["CSS"], draft: { tags: ["CSS"] } });
  await publishVersion(store, actor, "chosen", { expectedVersion: 1, draftRevision: 3 });
  expect(await tagsOf("chosen")).toEqual(["CSS", "css"]);
});

it("gives a draft its tags back also if nothing else was new in it", async () => {
  await publishTagged("a", 0, ["css"], "same");
  await saveTagged("a", 0, ["CSS"], { html: "same" });
  const draft = { title: expect.any(String), summary: expect.any(String), tags: ["CSS"] };
  expect(await itemOf("a")).toMatchObject({ tags: ["css"], draft });
  const renamed = await rename(["CSS", "css"], ["a"], { merges: true });
  // It would change nothing by now.
  expect(await itemOf("a")).toMatchObject({ tags: ["css"], hasUnpublishedChanges: false });
  expect(await undo(["CSS", "css"], renamed)).toMatchObject({ pages: idsOf(renamed) });
  expect(await itemOf("a")).toMatchObject({ tags: ["css"], draft });
});

it("does not hide a draft that has other tags than the page", async () => {
  await publishTagged("a", 0, ["css"], "one");
  await publishTagged("a", 1, ["css"], "two");
  await saveTagged("a", 0, ["CSS"], { html: "one" });
  await restoreVersion(store, actor, "a", 1, 2);
  await setTags(store, actor, "a", { tags: ["current"], expectedTags: ["css"] });
  // By then the draft is the same as the version that was restored, but the page is not.
  await rename(["CSS", "css"], ["a"]);
  expect(await itemOf("a")).toMatchObject({ tags: ["current"], draft: { tags: ["css"] } });
});

it("shows the old name to nobody who has not seen it", async () => {
  for (const id of ["a", "b"]) {
    await publishTagged(id, 0, []);
    await setTags(store, actor, id, { tags: ["private"], expectedTags: [] });
  }
  await setSharing(store, actor, "b", { visibility: "public", expectedVersion: 1 });
  const renamed = await rename(["private", "general"], ["a", "b"], { publicPages: ["b"] });
  await setSharing(store, actor, "a", { visibility: "public", expectedVersion: 1 });
  expect(await undo(["private", "general"], renamed)).toMatchObject({ pages: ["b"] });
  expect([await tagsOf("a"), await tagsOf("b")]).toEqual([["general"], ["private"]]);
});

it("does not say that another draft or version has its tags back", async () => {
  for (const id of ["a", "b"]) await saveTagged(id, 0, ["CSS"]);
  const renamed = await rename(["CSS", "css"], ["a", "b"]);
  for (const id of ["a", "b"]) await saveTagged(id, 2, ["new"], { html: "new" });
  for (const id of ["a", "b"]) await saveTagged(id, 3, ["CSS"], { html: "newer" });
  await publishTagged("a", 0, ["other"], "other");
  expect(await undo(["CSS", "css"], renamed)).toMatchObject({ pages: [] });

  // It has the name, and the revision that undoing would leave, but from somebody else.
  await saveTagged("c", 0, ["CSS"]);
  const again = await rename(["CSS", "css"], ["b", "c"]);
  await saveTagged("c", 2, ["CSS", "x"], { html: "other" });
  expect(await undo(["CSS", "css"], again)).toMatchObject({ pages: ["b"] });
});

it("undoes nothing that was chosen for a draft", async () => {
  // The owner changed the tags, and the draft would change them back.
  for (const id of ["before", "after"]) await publishTagged(id, 0, ["css"], "same");
  for (const id of ["before", "after"])
    await setTags(store, actor, id, { tags: ["CSS"], expectedTags: ["css"] });
  await saveTagged("before", 0, ["css"], { html: "same" });
  const seen = await itemOf("before");
  expect(seen).toMatchObject({ tags: ["CSS"], draft: { tags: ["css"] } });
  const renamed = await rename(["CSS", "css"], ["after", "before"], { merges: true });
  expect(await itemOf("before")).toMatchObject({ tags: ["css"], hasUnpublishedChanges: false });
  await saveTagged("after", 0, ["css"], { html: "same" });
  expect(await undo(["CSS", "css"], renamed)).toMatchObject({ pages: idsOf(renamed) });
  expect(await itemOf("before")).toEqual(seen);
  for (const id of ["before", "after"]) {
    await publishVersion(store, actor, id, { expectedVersion: 1, draftRevision: 1 });
    expect(await tagsOf(id)).toEqual(["css"]);
  }
});

it("does not touch a page of which only one part is as the renaming left it", async () => {
  for (const id of ["saved", "published"]) {
    await publishTagged(id, 0, ["CSS"]);
    await saveTagged(id, 0, ["CSS", "x"]);
  }
  const renamed = await rename(["CSS", "css"], ["saved", "published"]);
  await saveTagged("saved", 2, ["css", "new"], { html: "other" });
  await publishVersion(store, actor, "published", { expectedVersion: 1, draftRevision: 2 });
  expect(await undo(["CSS", "css"], renamed)).toMatchObject({ pages: [] });
  expect(await itemOf("saved")).toMatchObject({ tags: ["css"], draft: { tags: ["css", "new"] } });
  expect(await itemOf("published")).toMatchObject({ tags: ["css", "x"] });
});

it("does not bring back a draft that is done with", async () => {
  // Saved without a change after it was published, and with the tags spelled out.
  await publishTagged("a", 0, ["CSS"], "same");
  await saveTagged("a", 0, ["CSS"], { html: "same" });
  await saveTagged("b", 0, ["CSS"], { html: "published" });
  await publishVersion(store, actor, "b", { expectedVersion: 0, draftRevision: 1 });
  for (const id of ["a", "b"])
    expect(await itemOf(id)).toMatchObject({ hasUnpublishedChanges: false });
  const renamed = await rename(["CSS", "css"], ["a", "b"]);
  for (const id of ["a", "b"])
    expect(await itemOf(id)).toMatchObject({ tags: ["css"], hasUnpublishedChanges: false });
  const done = { pages: ["a", "b"] };
  expect(await undo(["CSS", "css"], renamed)).toMatchObject(done);
  expect(await undo(["CSS", "css"], renamed)).toMatchObject(done);
  for (const id of ["a", "b"]) {
    expect(await itemOf(id)).toMatchObject({ tags: ["CSS"], hasUnpublishedChanges: false });
    expect(await getDraft(store, actor, id)).toMatchObject({ changesTags: true });
  }
});

it("changes all pages or none, and starts again if one changes in between", async () => {
  await publishTagged("a", 0, ["CSS"]);
  await publishTagged("b", 0, ["CSS", "x"]);
  let writes = 0;
  const racing = withBatch(async (statements) => {
    if (statements.length === 4 && writes++ === 0) {
      await setTags(store, actor, "b", { tags: ["CSS", "y"], expectedTags: ["CSS", "x"] });
      await expect(db.batch(statements)).rejects.toThrow("NOT NULL");
      expect([await tagsOf("a"), await tagsOf("b")]).toEqual([["CSS"], ["CSS", "y"]]);
      throw new Error("D1_ERROR: NOT NULL constraint failed: items.updated_at");
    }
    return db.batch(statements);
  });
  expect((await rename(["CSS", "css"], ["a", "b"], { target: racing })).pages).toHaveLength(2);
  expect(writes).toBe(2);
  expect([await tagsOf("a"), await tagsOf("b")]).toEqual([["css"], ["css", "y"]]);

  // By then one of them does not have it any more, so the owner has to look again.
  for (const leave of [
    () => publishTagged("b", 1, ["other"]),
    () => deleteItem(store, actor, "c", { expectedVersion: 1, expectedDraftRevision: 0 }),
  ]) {
    await publishTagged("c", 0, ["css"]);
    const pages = (await listItems(store, actor, { query: "css", sort: "id", limit: 50 })).items;
    let hasLeft = false;
    const late = withBatch(async (statements) => {
      if (statements.length === 4 && !hasLeft) {
        hasLeft = true;
        await leave();
      }
      return db.batch(statements);
    });
    const ids = pages.map(({ id }) => id);
    await expectCode(rename(["css", "style"], ids, { target: late }), "VERSION_CONFLICT");
    expect([hasLeft, await tagsOf("a")]).toEqual([true, ["css"]]);
  }
});

it("notices what changes elsewhere until the moment it writes", async () => {
  await publishTagged("a", 0, ["CSS"]);
  await publishTagged("b", 0, ["x"]);
  const during = (act: () => Promise<unknown>) => {
    let isOver = false;
    return withBatch(async (statements) => {
      if (statements.length === 4 && !isOver) {
        isOver = true;
        await act();
      }
      return db.batch(statements);
    });
  };
  const change = (from: string[], to: string[]) => () =>
    setTags(store, actor, "b", { tags: to, expectedTags: from });
  // Another page would keep the old name.
  let target = during(change(["x"], ["CSS"]));
  await expectCode(rename(["CSS", "css"], ["a"], { target }), "VERSION_CONFLICT");
  // Two tags would become one, and nobody has said so.
  await change(["CSS"], ["x"])();
  target = during(change(["x"], ["css"]));
  await expectCode(rename(["CSS", "css"], ["a"], { target }), "VERSION_CONFLICT");
  // What is new and has neither is no reason to ask.
  target = during(() => publishTagged("c", 0, ["y"]));
  const renamed = await rename(["CSS", "css"], ["a"], { target, merges: true });
  expect(renamed.pages).toHaveLength(1);

  // The page is not given back what it does not have any more.
  target = during(() => setTags(store, actor, "a", { tags: ["z"], expectedTags: ["css"] }));
  expect(await undo(["CSS", "css"], renamed, { target })).toMatchObject({ pages: [] });
  expect(await tagsOf("a")).toEqual(["z"]);
});

it("does not take what somebody else did for its own", async () => {
  await publishTagged("a", 0, ["CSS"]);
  await publishTagged("b", 0, ["css"]);
  let isOver = false;
  const target = withBatch(async (statements) => {
    if (statements.length === 4 && !isOver) {
      isOver = true;
      await setTags(store, actor, "a", { tags: ["CSS", "css"], expectedTags: ["CSS"] });
      await rename(["CSS", "css"], ["a"], { merges: true });
    }
    return db.batch(statements);
  });
  const { pages } = await rename(["CSS", "css"], ["a"], { merges: true, target });
  // It had both by then, so nothing here knows how to undo it.
  expect(pages).toEqual([]);
});

it("does not take the same outcome for its own either", async () => {
  await publishTagged("a", 0, ["ai"]);
  await saveTagged("a", 0, ["CSS", "css"]);
  let isOver = false;
  const target = withBatch(async (statements) => {
    if (statements.length === 4 && !isOver) {
      isOver = true;
      await saveTagged("a", 1, ["css"]);
    }
    return db.batch(statements);
  });
  const { pages } = await rename(["CSS", "css"], ["a"], { merges: true, target });
  expect(pages).toEqual([]);
});

it("still tells how to undo it if D1 did not say that it was done", async () => {
  await publishTagged("a", 0, ["CSS", "css"]);
  let isLost = false;
  const flaky = withBatch(async (statements) => {
    const results = await db.batch(statements);
    if (statements.length !== 4 || isLost) return results;
    isLost = true;
    throw new Error("D1_ERROR: Network connection lost.");
  });
  const { pages } = await rename(["CSS", "css"], ["a"], { merges: true, target: flaky });
  expect(isLost).toBe(true);
  expect(pages).toMatchObject([{ id: "a", tags: "merged" }]);
  expect(await countPendingJournal(store)).toBe(0);
});

it("leaves what could not be written to the journal to the hourly job", async () => {
  await publish("a", 0, "one");
  await setTags(store, actor, "a", { tags: ["CSS"], expectedTags: [] });
  const target = storeWithoutJournal;
  expect(await rename(["CSS", "css"], ["a"], { target })).toMatchObject({ journalPending: true });
  expect(await tagsOf("a")).toEqual(["css"]);
  expect(await countPendingJournal(store)).toBe(1);
  await retryPendingJournal(store);
  expect(await countPendingJournal(store)).toBe(0);
});

it("renames a tag that hundreds of pages have", async () => {
  await publishTagged("a", 0, ["CSS"]);
  await db.batch([
    db.prepare(
      `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 450)
       INSERT INTO items (id, workspace_id, latest_version, created_by, created_at, updated_at)
       SELECT 'p' || i, 'default', 1, 'eric', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z'
       FROM n`,
    ),
    db.prepare(
      `INSERT INTO versions (item_id, version, workspace_id, title, summary, tags, fingerprint,
                             published_by, published_at)
       SELECT i.id, 1, 'default', i.id, '', '["CSS"]', v.fingerprint, 'eric', i.created_at
       FROM items i JOIN versions v ON v.item_id = 'a' WHERE i.id <> 'a'`,
    ),
  ]);
  const ids = ["a", ...Array.from({ length: 450 }, (_, i) => `p${i + 1}`)];
  const renamed = await rename(["CSS", "css"], ids);
  expect(renamed.pages).toHaveLength(451);
  expect(renamed.journalPending).toBe(true);
  expect(await count("items", `tags = '["css"]'`)).toBe(451);
  expect(await undo(["CSS", "css"], renamed)).toMatchObject({ pages: idsOf(renamed) });
  expect(await count("items", `tags = '["CSS"]'`)).toBe(451);
});
