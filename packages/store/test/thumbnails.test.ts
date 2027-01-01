import { beforeEach, expect, it, vi } from "vitest";
import type { ThumbnailJob } from "../src/index.ts";
import { GUEST_THUMBNAILS_PER_DAY } from "../src/index.ts";
import {
  actor,
  content,
  count,
  interrupted,
  interruptedQuery,
  publish,
  store,
  useDatabase,
} from "./helpers.ts";
import {
  deleteItem,
  findDueThumbnail,
  findPublicThumbnail,
  findThumbnail,
  getItem,
  giveUpThumbnail,
  listDueThumbnails,
  listPublicItems,
  openThumbnail,
  saveDraft,
  saveThumbnail,
  setSharing,
  spendGuestThumbnail,
  sweepThumbnails,
} from "./promised.ts";

useDatabase();

const HOUR = 60 * 60 * 1000;
const version = (itemId: string, number: number): ThumbnailJob => ({
  itemId,
  type: "version",
  number,
});
const draft = (itemId: string, number: number): ThumbnailJob => ({ itemId, type: "draft", number });
const save = async (itemId: string, expectedRevision: number, html: string) =>
  saveDraft(store, actor, itemId, {
    expectedRevision,
    baseVersion: 0,
    content: await content(html),
  });
const take = (job: ThumbnailJob, picture = "picture", to = store) =>
  saveThumbnail(to, job, new TextEncoder().encode(picture).buffer as ArrayBuffer);
const nameOf = async (itemId: string) => (await getItem(store, actor, itemId)).item.thumbnail;
const keys = async () =>
  (await store.bucket.list({ prefix: "thumbnails/" })).objects.map(({ key }) => key);
/** What the library shows. */
const shown = async (itemId: string) => {
  const key = await findThumbnail(store, actor, itemId, (await nameOf(itemId)) ?? "");
  const opened = key && (await openThumbnail(store, key));
  return opened ? new Response(opened.body).text() : null;
};
/** As if that much time had passed. */
const at = async <T>(milliseconds: number, act: () => Promise<T>) => {
  vi.setSystemTime(Date.now() + milliseconds);
  try {
    return await act();
  } finally {
    vi.useRealTimers();
  }
};

beforeEach(() => vi.useRealTimers());

it("needs a picture of the latest version, or of the draft while nothing is published", async () => {
  await save("page", 0, "one");
  expect(await findDueThumbnail(store, draft("page", 1))).toEqual({ guest: null });
  await save("page", 1, "two");
  expect(await findDueThumbnail(store, draft("page", 1))).toBeNull();
  expect(await findDueThumbnail(store, draft("page", 2))).toEqual({ guest: null });

  await publish("page", 0, "three");
  expect(await findDueThumbnail(store, draft("page", 2))).toBeNull();
  expect(await findDueThumbnail(store, version("page", 1))).toEqual({ guest: null });
  expect(await take(version("page", 1))).toBe(true);
  expect(await findDueThumbnail(store, version("page", 1))).toBeNull();
  // A message can come twice.
  expect(await take(version("page", 1), "again")).toBe(false);
  expect(await shown("page")).toBe("picture");
  expect(await keys()).toHaveLength(1);
});

it("shows the picture from before until there is a new one, and then keeps only that", async () => {
  await publish("page", 0, "one");
  await take(version("page", 1), "first");
  const before = await nameOf("page");
  await publish("page", 1, "two");
  expect(await shown("page")).toBe("first");
  await take(version("page", 2), "second");
  expect(await shown("page")).toBe("second");
  expect(await nameOf("page")).not.toBe(before);
  expect(await findThumbnail(store, actor, "page", before ?? "")).toBeNull();
  expect(await keys()).toHaveLength(1);
});

it("does not keep a picture of what was replaced or deleted while it was taken", async () => {
  await publish("page", 0, "one");
  const publishing = interrupted(
    "put",
    "after",
    () => true,
    () => publish("page", 1, "two"),
  );
  expect(await take(version("page", 1), "late", publishing)).toBe(false);
  expect(await nameOf("page")).toBeNull();

  const deleting = interrupted(
    "put",
    "after",
    () => true,
    () => deleteItem(store, actor, "page", { expectedVersion: 2, expectedDraftRevision: 0 }),
  );
  expect(await take(version("page", 2), "late", deleting)).toBe(false);
  expect(await keys()).toEqual([]);
});

it("lists what is missing once nobody can be working on it any more", async () => {
  await publish("one", 0, "one");
  await save("two", 0, "two");
  expect(await listDueThumbnails(store, 10)).toEqual([]);
  await at(HOUR, async () => {
    const due = await listDueThumbnails(store, 10);
    expect(due).toHaveLength(2);
    expect(due).toEqual(expect.arrayContaining([version("one", 1), draft("two", 1)]));
    expect(await listDueThumbnails(store, 1)).toHaveLength(1);
  });
  await take(version("one", 1));
  await at(HOUR, async () => expect(await listDueThumbnails(store, 10)).toEqual([draft("two", 1)]));
});

it("lets a page go that cannot be pictured, and tries it again a day later", async () => {
  await publish("page", 0, "one");
  await take(version("page", 1), "first");
  await publish("page", 1, "two");
  await giveUpThumbnail(store, version("page", 2));
  expect(await shown("page")).toBe("first");
  expect(await findDueThumbnail(store, version("page", 2))).toBeNull();
  await at(HOUR, async () => expect(await listDueThumbnails(store, 10)).toEqual([]));
  await at(25 * HOUR, async () =>
    expect(await listDueThumbnails(store, 10)).toEqual([version("page", 2)]),
  );
  // Another version is something new to try.
  await publish("page", 2, "three");
  expect(await findDueThumbnail(store, version("page", 3))).toEqual({ guest: null });
});

it("opens a picture for everyone only while its page is public, and never one of a draft", async () => {
  await save("page", 0, "secret");
  await take(draft("page", 1), "draft");
  const secret = (await nameOf("page")) ?? "";
  await publish("page", 0, "one");
  const seen = { revision: 0, visibility: "private" } as const;
  await setSharing(store, actor, "page", {
    visibility: "public",
    expectedVersion: 1,
    expectedSharing: seen,
  });
  // The library goes on showing it until the one of the version is there.
  expect(await shown("page")).toBe("draft");
  expect(await findPublicThumbnail(store.db, "page", secret)).toBeNull();
  expect(await listPublicItems(store.db)).toMatchObject([{ id: "page", thumbnail: null }]);

  await take(version("page", 1));
  const name = (await nameOf("page")) ?? "";
  expect(await findPublicThumbnail(store.db, "page", name)).toBe(`thumbnails/page/${name}`);
  expect(await listPublicItems(store.db)).toMatchObject([{ id: "page", thumbnail: name }]);

  await setSharing(store, actor, "page", { visibility: "private" });
  expect(await findPublicThumbnail(store.db, "page", name)).toBeNull();
  const stranger = { workspaceId: "another", name: "x" };
  expect(await findThumbnail(store, stranger, "page", name)).toBeNull();
});

it("sweeps what nobody has any more, and has a picture that is gone taken again", async () => {
  for (const id of ["kept", "deleted", "lost"]) {
    await publish(id, 0, id);
    await take(version(id, 1));
  }
  const name = (await nameOf("deleted")) ?? "";
  await deleteItem(store, actor, "deleted", { expectedVersion: 1, expectedDraftRevision: 0 });
  expect(await findThumbnail(store, actor, "deleted", name)).toBeNull();
  await store.bucket.delete(`thumbnails/lost/${await nameOf("lost")}`);
  // One that is about to be recorded, and a file that is none of ours.
  await store.bucket.put("thumbnails/kept/new.webp", "x");
  await store.bucket.put("blobs/other", "x");

  expect(await sweepThumbnails(store)).toBe(1);
  expect(await keys()).toHaveLength(2);
  expect(await shown("kept")).toBe("picture");
  expect(await findDueThumbnail(store, version("lost", 1))).toEqual({ guest: null });
  expect(await count("thumbnails")).toBe(1);

  await at(HOUR, async () => expect(await sweepThumbnails(store)).toBe(1));
  expect(await keys()).toEqual([`thumbnails/kept/${await nameOf("kept")}`]);
  expect(await store.bucket.head("blobs/other")).not.toBeNull();
});

it("keeps a picture that replaced another one during a sweep", async () => {
  await publish("page", 0, "one");
  await take(version("page", 1), "first");
  await publish("page", 1, "two");
  const replacing = interruptedQuery("after", "r2_key IS NOT NULL", () =>
    take(version("page", 2), "second"),
  );
  await sweepThumbnails(replacing);
  expect(await shown("page")).toBe("second");
});

it("takes only so many for guests in a day, however many come at once", async () => {
  const spend = (times: number) =>
    Promise.all(Array.from({ length: times }, () => spendGuestThumbnail(store)));
  const spent = await spend(GUEST_THUMBNAILS_PER_DAY + 5);
  expect(spent.filter(Boolean)).toHaveLength(GUEST_THUMBNAILS_PER_DAY);
  await at(25 * HOUR, async () => expect(await spendGuestThumbnail(store)).toBe(true));
});
