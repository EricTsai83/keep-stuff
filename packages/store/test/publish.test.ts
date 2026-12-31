import { expect, it } from "vitest";
import {
  actor,
  content,
  count,
  expectCode,
  publish,
  store,
  upload,
  useDatabase,
} from "./helpers.ts";
import {
  deleteItem,
  getDraft,
  getItem,
  getVersion,
  listItems,
  publishVersion,
  restoreVersion,
  saveDraft,
  setSharing,
  setTags,
} from "./promised.ts";

useDatabase();

it("publishes versions in order and starts private", async () => {
  expect(await publish("basic", 0, "one")).toMatchObject({ version: 1, journalPending: false });
  expect(await publish("basic", 1, "two")).toMatchObject({ version: 2 });
  const { item, versions } = await getItem(store, actor, "basic");
  expect(item).toMatchObject({
    visibility: "private",
    shareKey: null,
    latestVersion: 2,
    title: "two",
  });
  expect(versions.map((v) => v.version)).toEqual([2, 1]);
});

it("returns the original result when a publish is retried", async () => {
  const first = await publish("retry", 0, "one");
  await new Promise((resolve) => setTimeout(resolve, 5));
  expect(await publish("retry", 0, "one")).toEqual(first);
  await publish("retry", 1, "two");
  expect(await publish("retry", 0, "one")).toEqual(first);
  expect(await count("versions", "item_id = 'retry'")).toBe(2);
});

it("rejects stale and future expectations without leaving partial data", async () => {
  await publish("stale", 0, "one");
  await publish("stale", 1, "two");
  const before = await count("version_files");
  await expectCode(publish("stale", 0, "other"), "VERSION_CONFLICT");
  await expectCode(publish("stale", 1, "other"), "VERSION_CONFLICT");
  await expectCode(publish("stale", 7, "other"), "VERSION_CONFLICT");
  await expectCode(publish("never-seen", 3, "other"), "VERSION_CONFLICT");
  expect(await count("version_files")).toBe(before);
  expect(await count("items", "id = 'never-seen'")).toBe(0);
});

it("lets exactly one of many concurrent publishes win", async () => {
  await publish("race", 0, "one");
  const contents = await Promise.all(["a", "b", "c", "d", "e"].map((html) => content(html)));
  const results = await Promise.allSettled(
    contents.map((c) => publishVersion(store, actor, "race", { expectedVersion: 1, content: c })),
  );
  expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  for (const result of results) {
    if (result.status === "rejected") expect(result.reason._tag).toBe("VERSION_CONFLICT");
  }
  expect(await count("version_files", "item_id = 'race'")).toBe(2);
});

it("gives concurrent retries of one publish the same version", async () => {
  const same = await content("same");
  const results = await Promise.all(
    [1, 2, 3].map(() =>
      publishVersion(store, actor, "same", { expectedVersion: 0, content: same }),
    ),
  );
  expect(new Set(results.map((r) => `${r.version} ${r.publishedAt}`)).size).toBe(1);
});

it("names the files that still need uploading", async () => {
  const missing = "f".repeat(64);
  const incomplete = await content("x", {
    files: [{ kind: "site", path: "a.js", sha256: missing }],
  });
  await expect(
    publishVersion(store, actor, "incomplete", { expectedVersion: 0, content: incomplete }),
  ).rejects.toMatchObject({ _tag: "MISSING_BLOB", details: { sha256: [missing] } });
  expect(await count("items", "id = 'incomplete'")).toBe(0);
});

it("keeps other workspaces out", async () => {
  await store.db
    .prepare("INSERT INTO workspaces (id, name, created_at) VALUES ('other', 'Other', 'now')")
    .run();
  const stranger = { workspaceId: "other", name: "stranger" };
  await publish("mine", 0, "one");
  const theirs = await content("theirs");
  await expectCode(
    publishVersion(store, stranger, "mine", { expectedVersion: 1, content: theirs }),
    "FORBIDDEN",
  );
  await expectCode(getItem(store, stranger, "mine"), "FORBIDDEN");
  await expectCode(getVersion(store, stranger, "mine", 1), "NOT_FOUND");
  const { items } = await listItems(store, stranger, { query: "", sort: "updated", limit: 50 });
  expect(items).toEqual([]);
});

it("restores an old version as a new one", async () => {
  await publish("rollback", 0, "one");
  await publish("rollback", 1, "two");
  expect(await restoreVersion(store, actor, "rollback", 1, 2)).toMatchObject({ version: 3 });
  const [v1, v3] = await Promise.all([1, 3].map((n) => getVersion(store, actor, "rollback", n)));
  expect(v3?.files).toEqual(v1?.files);
  expect(v3?.publishedAt).not.toBe(v1?.publishedAt);
  // Sending the same restore twice is a retry, not a second version.
  expect(await restoreVersion(store, actor, "rollback", 1, 2)).toMatchObject({ version: 3 });
  await expectCode(restoreVersion(store, actor, "rollback", 1, 1), "VERSION_CONFLICT");

  // Whoever was told that nobody else can see it has to hear about the readers first.
  const seen = { revision: 0, visibility: "private" } as const;
  await setSharing(store, actor, "rollback", { visibility: "public", expectedVersion: 3 });
  await expectCode(restoreVersion(store, actor, "rollback", 2, 3, seen), "VERSION_CONFLICT");
  const now = { revision: 1, visibility: "public" } as const;
  expect(await restoreVersion(store, actor, "rollback", 2, 3, now)).toMatchObject({ version: 4 });
});

it("saves drafts with their own conflict check, then publishes the reviewed one", async () => {
  const save = async (expectedRevision: number, html: string) =>
    saveDraft(store, actor, "draft", {
      expectedRevision,
      baseVersion: 0,
      content: await content(html, { tags: ["tag"] }),
    });
  const first = await save(0, "d1");
  expect(first.revision).toBe(1);
  expect(await save(0, "d1")).toEqual(first);
  await expectCode(save(0, "other"), "DRAFT_CONFLICT");
  expect((await save(1, "d2")).revision).toBe(2);
  expect(await getDraft(store, actor, "draft")).toMatchObject({ revision: 2, title: "d2" });

  const draftOnly = (await getItem(store, actor, "draft")).item;
  expect(draftOnly).toMatchObject({ latestVersion: 0, title: "d2", hasUnpublishedChanges: true });

  const input = { expectedVersion: 0, draftRevision: 2 };
  await expectCode(
    publishVersion(store, actor, "draft", { expectedVersion: 0, draftRevision: 1 }),
    "DRAFT_CONFLICT",
  );
  const published = await publishVersion(store, actor, "draft", input);
  expect(await publishVersion(store, actor, "draft", input)).toEqual(published);
  expect((await getItem(store, actor, "draft")).item.hasUnpublishedChanges).toBe(false);

  // What a newer draft says comes along, as a search finds the item by it.
  expect((await getItem(store, actor, "draft")).item.draft).toBeUndefined();
  await save(2, "d3");
  expect((await getItem(store, actor, "draft")).item).toMatchObject({
    title: "d2",
    draft: { title: "d3", tags: ["tag"] },
  });
});

it("keeps a draft in sight until it is published or something new is", async () => {
  const save = async (expectedRevision: number, html: string) =>
    saveDraft(store, actor, "aside", {
      ...{ expectedRevision, baseVersion: 2 },
      content: await content(html),
    });
  const isOpen = async () => {
    const { items } = await listItems(store, actor, { query: "aside", sort: "updated", limit: 50 });
    const { item } = await getItem(store, actor, "aside");
    expect(items[0]).toEqual(item);
    return item.hasUnpublishedChanges;
  };
  await publish("aside", 0, "one");
  await publish("aside", 1, "two");
  await save(0, "work");
  expect(await isOpen()).toBe(true);
  // An old version comes back, which has nothing to do with the draft.
  await restoreVersion(store, actor, "aside", 1, 2);
  expect(await isOpen()).toBe(true);
  await publishVersion(store, actor, "aside", { expectedVersion: 3, draftRevision: 1 });
  expect(await isOpen()).toBe(false);
  await restoreVersion(store, actor, "aside", 2, 4);
  expect(await isOpen()).toBe(false);

  await save(1, "more");
  expect(await isOpen()).toBe(true);
  await publish("aside", 5, "something else");
  expect(await isOpen()).toBe(false);
  // Something old that is saved again is meant to be published again.
  await save(2, "one");
  expect(await isOpen()).toBe(true);
  // The same as what is published says nothing new, also when that is not the latest any more.
  await save(3, "something else");
  expect(await isOpen()).toBe(false);
  await restoreVersion(store, actor, "aside", 1, 6);
  expect(await isOpen()).toBe(false);
});

it("lets one of several concurrent saves win", async () => {
  const contents = await Promise.all(["a", "b", "c"].map((html) => content(html)));
  const results = await Promise.allSettled(
    contents.map((c) =>
      saveDraft(store, actor, "draft-race", { expectedRevision: 0, baseVersion: 0, content: c }),
    ),
  );
  expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  expect(await count("draft_files", "item_id = 'draft-race'")).toBe(1);
});

it("refuses every write to a deleted item", async () => {
  await publish("gone", 0, "one");
  await deleteItem(store, actor, "gone", { expectedVersion: 1, expectedDraftRevision: 0 });
  await expectCode(publish("gone", 1, "two"), "ITEM_DELETED");
  await expectCode(publish("gone", 0, "one"), "ITEM_DELETED");
  const c = await content("d");
  await expectCode(
    saveDraft(store, actor, "gone", { expectedRevision: 0, baseVersion: 1, content: c }),
    "ITEM_DELETED",
  );
});

it("searches all terms and pages through every item once", async () => {
  const make = (id: string, title: string, tags: string[]) =>
    content(id, { title, tags }).then((c) =>
      publishVersion(store, actor, id, { expectedVersion: 0, content: c }),
    );
  await make("search-fonts", "Next.js 字型載入", ["效能"]);
  await make("search-images", "Next.js 圖片載入", ["效能"]);
  await make("search-percent", "100% 完成", []);
  const search = async (query: string) =>
    (await listItems(store, actor, { query, sort: "updated", limit: 50 })).items
      .map((item) => item.id)
      .sort();
  expect(await search("next.js 字型")).toEqual(["search-fonts"]);
  expect(await search("NEXT.JS 效能")).toEqual(["search-fonts", "search-images"]);
  expect(await search("0% 完")).toEqual(["search-percent"]);
  expect(await search("next.js 不存在")).toEqual([]);
  await make("search-case", "Über uns", ["ПРИВЕТ"]);
  for (const query of ["Über", "über", "ÜBER привет", "Привет"]) {
    expect(await search(query), query).toEqual(["search-case"]);
  }
  const sought = { query: "載入", sort: "id", limit: 1 } as const;
  const first = await listItems(store, actor, sought);
  expect(first.items.map(({ id }) => id)).toEqual(["search-fonts"]);
  const second = await listItems(store, actor, { ...sought, cursor: first.nextCursor ?? "" });
  expect(second.items.map(({ id }) => id)).toEqual(["search-images"]);
  expect(second.nextCursor).toBeNull();

  for (const sort of ["updated", "id"] as const) {
    const seen: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await listItems(store, actor, { query: "", sort, limit: 2, cursor });
      seen.push(...page.items.map((item) => item.id));
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    expect(new Set(seen).size).toBe(seen.length);
    expect(seen).toHaveLength(await count("items", "deleted_at IS NULL"));
  }
});

it("searches a library that is too large to be read at once", async () => {
  await publish("item", 0, "one");
  await store.db
    .prepare(
      `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 1200)
       INSERT INTO items (id, workspace_id, latest_version, created_by, created_at, updated_at)
       SELECT printf('copy-%04d', i), workspace_id, 1, created_by, created_at, updated_at
       FROM items, n WHERE id = 'item'`,
    )
    .run();
  await store.db
    .prepare(
      `INSERT INTO versions (item_id, version, workspace_id, title, summary, tags, fingerprint,
                             published_by, published_at)
       SELECT i.id, 1, v.workspace_id, iif(i.id IN ('copy-0500', 'copy-0501', 'copy-1200'), 'Über', 'x'),
              v.summary, v.tags, v.fingerprint, v.published_by, v.published_at
       FROM items i, versions v WHERE v.item_id = 'item' AND i.id <> 'item'`,
    )
    .run();
  const ids = async (input: { sort: "id" | "updated"; limit: number }) => {
    const all: string[] = [];
    let cursor: string | null | undefined;
    do {
      const page = await listItems(store, actor, {
        query: "über",
        ...input,
        ...(cursor && { cursor }),
      });
      all.push(...page.items.map(({ id }) => id));
      cursor = page.nextCursor;
    } while (cursor);
    return all;
  };
  const sought = ["copy-0500", "copy-0501", "copy-1200"];
  for (const limit of [1, 2, 3, 100]) {
    expect(await ids({ sort: "id", limit })).toEqual(sought);
    expect(await ids({ sort: "updated", limit })).toEqual(sought.toReversed());
  }
});

it("takes no new files that no disk could hold, but leaves those that are there", async () => {
  const sha256 = await upload("x");
  const files = ["data", "data/part.json"].map((path) => ({
    kind: "source" as const,
    path,
    sha256,
  }));
  const bad = await content("bad", { files });
  const draft = { expectedRevision: 0, baseVersion: 0, content: bad };
  const publishing = publishVersion(store, actor, "bad", { expectedVersion: 0, content: bad });
  await expectCode(publishing, "INVALID_INPUT");
  await expectCode(saveDraft(store, actor, "bad", draft), "INVALID_INPUT");
  // As from a backup.
  await saveDraft(store, actor, "bad", { ...draft, savedAt: "2026-01-02T03:04:05.000Z" });
  // The answer to a retry got lost, and meanwhile the rule came.
  expect(await saveDraft(store, actor, "bad", draft)).toMatchObject({ revision: 1 });
  const published = { expectedVersion: 0, draftRevision: 1 };
  await publishVersion(store, actor, "bad", published);
  const again = publishVersion(store, actor, "bad", { expectedVersion: 0, content: bad });
  expect(await again).toMatchObject({ version: 1 });
  await restoreVersion(store, actor, "bad", 1, 1);
  await setTags(store, actor, "bad", { tags: ["new"], expectedTags: [] });
  expect((await getItem(store, actor, "bad")).item).toMatchObject({
    latestVersion: 2,
    tags: ["new"],
  });
});

it("accepts a version with the maximum number of files", async () => {
  const sha256 = await upload("shared");
  const files = Array.from({ length: 499 }, (_, i) => ({
    kind: "site" as const,
    path: `assets/some-long-directory-name/file-${i}.js`,
    sha256,
  }));
  const big = await content("big", { files });
  await publishVersion(store, actor, "big", { expectedVersion: 0, content: big });
  expect((await getVersion(store, actor, "big", 1)).files).toHaveLength(500);
});
